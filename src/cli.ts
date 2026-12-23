#!/usr/bin/env node
import { parseArgs } from 'node:util'
import {
  cancelRunOrders,
  createAdapters,
  fixtureAdapter,
  IcebergJournal,
  planIceberg,
  runIceberg,
} from './index.js'
import { check, exchanges, InputError } from './model.js'
import { validate, type Config } from './planner.js'
import type { JournalRecord, State } from './journal.js'

const help = `iceberg-chase-order-bot 0.1.0
  plan | run   --exchange NAME --market spot|perp --symbol SYMBOL --side buy|sell
               --total-size Q | --total-notional USD
               --clip-size Q | --clip-notional USD
  cancel       --run-id ID [--live --confirm]
  status       [--run-id ID]

Markets: gateio, kucoin, coinbase, hyperliquid, kraken, htx. Use venue-native symbols.
Pricing: --peg best|mid|passive --offset-ticks N | --offset-bps N --post-only
         --limit-price P --max-chase-bps N --repeg-ticks N | --repeg-bps N
Sizing:  --clip-variance-pct N --seed TEXT
Limits:  --max-clip-notional USD --max-total-notional USD --max-open-orders N
         --max-repegs N --max-duration-sec N --max-cycles N --poll-interval-ms N
         --allow-exchanges CSV --allow-symbols CSV --client-id-prefix TEXT
I/O:     --fixture FILE --journal FILE --run-id ID --format table|json
Live execution requires --live --confirm and exchange credentials. Default is dry-run.`
const booleanNames = ['post-only', 'live', 'confirm', 'help']
const stringNames =
  'exchange market symbol side total-size total-notional clip-size clip-notional clip-variance-pct seed peg offset-ticks offset-bps limit-price max-chase-bps repeg-ticks repeg-bps poll-interval-ms max-repegs max-duration-sec max-cycles max-clip-notional max-total-notional max-open-orders allow-exchanges allow-symbols client-id-prefix fixture journal run-id format'.split(
    ' ',
  )
const integers = ['poll-interval-ms', 'max-repegs', 'max-duration-sec', 'max-cycles', 'max-open-orders']
const io = ['fixture', 'journal', 'run-id', 'format', 'max-cycles', 'live', 'confirm', 'help']
function overview(s: State) {
  return {
    runId: s.runId,
    mode: s.live ? 'live' : 'dry',
    exchange: s.config.exchange,
    market: s.config.market,
    symbol: s.config.symbol,
    reason: s.reason,
    filled: s.filled,
    remaining: s.remaining,
    average: s.average,
    repegs: s.repegs,
    open: s.open,
  }
}
function display(e: JournalRecord) {
  switch (e.type) {
    case 'config':
      return `Run ${e.runId} (${e.live ? 'live' : 'dry'}) · planned clips ${e.plan.clips.join(', ')} · bound ${e.plan.bound}`
    case 'stop':
      return `stopping · ${e.reason}`
    case 'decision': {
      const x = e.exposure
      const caps = x
        ? ` · clip ${x.clip}/${x.clipCap} · total ${x.total}/${x.totalCap} · caps ${x.withinCaps ? 'pass' : 'exceeded'}`
        : ''
      return `${e.decision} · peg ${e.price} · bound ${e.bound}${caps}`
    }
    case 'intent':
      return `clip ${e.clip + 1} · ${e.order.side} ${e.order.size} @ ${e.order.price} · ${e.order.clientId}`
    case 'ack':
      return `ack ${e.orderId}`
    case 'progress':
      return `progress ${e.receipt.orderId} · filled ${e.receipt.filled} @ ${e.receipt.average}`
    case 'cancel-intent':
      return `cancel ${e.orderId} · ${e.reason}`
    case 'cancel-receipt':
      return `cancel acknowledged ${e.orderId}`
    case 'summary':
      return `${e.reason} · filled ${e.filled} · remaining ${e.remaining}`
  }
}
async function main() {
  let parsed
  try {
    parsed = parseArgs({
      options: Object.fromEntries([
        ...booleanNames.map((k) => [k, { type: 'boolean' }]),
        ...stringNames.map((k) => [k, { type: 'string' }]),
      ]),
      allowPositionals: true,
    })
  } catch {
    throw new InputError('Invalid arguments. See --help.')
  }
  const v = parsed.values as Record<string, string | boolean | undefined>,
    [command, ...extra] = parsed.positionals
  if (v.help || !command) {
    console.log(help)
    return
  }
  check(
    !extra.length && ['plan', 'run', 'status', 'cancel'].includes(command),
    'Unknown command. See --help.',
  )
  const json = v.format === 'json'
  check(v.format === undefined || v.format === 'table' || json, 'Invalid format')
  const journal = new IcebergJournal(v.journal as string | undefined),
    runId = v['run-id'] as string | undefined
  const options = { journal, runId, live: v.live === true, confirm: v.confirm === true }
  if (command === 'status') {
    const rows = journal.status(runId).map(overview)
    if (json) console.log(JSON.stringify(rows))
    else
      for (const s of rows)
        console.log(
          `${s.runId}  ${s.mode}  ${s.symbol}  ${s.reason}  filled=${s.filled}  remaining=${s.remaining}  avg=${s.average}  repegs=${s.repegs}  open=${s.open?.order.clientId ?? '-'}`,
        )
    return
  }
  check(!v.fixture || !v.live, 'Fixture supports dry-run only')
  if (command === 'cancel') {
    check(runId, 'cancel requires --run-id')
    const r = await cancelRunOrders(runId, options)
    console.log(
      json
        ? JSON.stringify(r)
        : `${r.preview ? 'Preview' : 'Cancelled'} ${r.runId}  open=${r.open?.order.clientId ?? '-'}  remaining=${r.remaining}`,
    )
    return
  }
  const prior = command === 'run' && runId ? journal.status(runId)[0]?.config : undefined
  const config: Record<string, unknown> = { ...prior }
  for (const [k, value] of Object.entries(v)) {
    if (io.includes(k)) continue
    const name = k.replace(/-([a-z])/g, (_, s: string) => s.toUpperCase())
    config[name] = integers.includes(k)
      ? Number(value)
      : k.startsWith('allow-')
        ? String(value)
            .split(',')
            .map((s) => s.trim())
        : value
  }
  const c = config as unknown as Config
  check(exchanges.includes(c.exchange), 'Choose an exchange. See --help.')
  validate(c)
  const adapter = v.fixture ? fixtureAdapter(String(v.fixture)) : createAdapters()[c.exchange]
  if (command === 'plan') {
    const plan = planIceberg(c, await adapter.snapshot(c))
    if (json) console.log(JSON.stringify(plan))
    else {
      console.log(
        `${c.exchange} ${c.market} ${c.symbol} · ${c.side} · bid ${plan.book.bid} · ask ${plan.book.ask}`,
      )
      console.log(
        `peg ${plan.anchor} · bound ${plan.bound} · clip cap ${plan.maxClipNotional} · total cap ${plan.maxTotalNotional}`,
      )
      console.log('clip  size  price')
      plan.clips.forEach((q, i) => console.log(`${i + 1}  ${q}  ${plan.anchor}`))
    }
    return
  }
  const state = await runIceberg(c, {
    ...options,
    adapter,
    maxCycles: v['max-cycles'] === undefined ? undefined : Number(v['max-cycles']),
    onRecord: (e) => console.log(json ? JSON.stringify(e) : display(e)),
  })
  if (json) console.log(JSON.stringify(overview(state)))
}
main().catch((e) => {
  console.error(
    e instanceof InputError
      ? e.message
      : 'Operation failed. Check arguments, journal access and market data.',
  )
  process.exitCode = 1
})
