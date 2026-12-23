import { randomBytes, randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import { createAdapters } from './adapters/index.js'
import {
  D,
  check,
  floor,
  tickAt,
  InputError,
  type Adapter,
  type Book,
  type Order,
  type Receipt,
} from './model.js'
import { apply, IcebergJournal, replay, type Entry, type JournalRecord, type State } from './journal.js'
import {
  checkClip,
  computePegPrice,
  outside,
  planIceberg,
  shouldRepeg,
  validate,
  type Config,
} from './planner.js'

export interface ExecutionOptions {
  adapter?: Adapter
  journal?: IcebergJournal
  runId?: string
  live?: boolean
  confirm?: boolean
  maxCycles?: number
  onRecord?: (e: JournalRecord) => void
}
type Write = (e: Exclude<Entry, { type: 'config' }>) => void
const configKeys =
  'exchange market symbol side totalSize totalNotional clipSize clipNotional clipVariancePct seed peg offsetTicks offsetBps postOnly limitPrice maxChaseBps repegBps repegTicks pollIntervalMs maxRepegs maxDurationSec maxClipNotional maxTotalNotional maxOpenOrders allowExchanges allowSymbols clientIdPrefix'.split(
    ' ',
  )
function cleanConfig(input: Config) {
  const c = Object.fromEntries(
    configKeys
      .filter((k) => input[k as keyof Config] !== undefined)
      .map((k) => [k, input[k as keyof Config]]),
  ) as unknown as Config
  validate(c)
  check(c.postOnly === undefined || typeof c.postOnly === 'boolean', 'Invalid post-only flag')
  return structuredClone(c)
}
function validateRunId(id: string) {
  check(/^[A-Za-z0-9._-]{1,100}$/.test(id), 'Invalid run ID')
}
function authorize(c: Config, options: ExecutionOptions, adapter: Adapter) {
  if (options.live === true) {
    check(options.confirm === true, 'Live execution requires --live and --confirm')
    check(!c.allowExchanges || c.allowExchanges.includes(c.exchange), 'Exchange outside allowlist')
    check(!c.allowSymbols || c.allowSymbols.includes(c.symbol), 'Symbol outside allowlist')
    adapter.authorize(c)
  }
}
function writer(s: State, append: (e: JournalRecord) => void, options: ExecutionOptions): Write {
  return (e) => {
    apply(s, e)
    const row = { ...e, time: Date.now(), runId: s.runId }
    append(row)
    options.onRecord?.(structuredClone(row))
  }
}
function summary(s: State, write: Write, reason: string, terminal: boolean) {
  write({ type: 'summary', reason, terminal, filled: s.filled, remaining: s.remaining })
}
async function reconcile(s: State, a: Adapter, write: Write, simulate: boolean) {
  const active = s.open!
  const o = active.order
  let r: Receipt
  if (s.live) r = await a.status(o, active.orderId)
  else {
    let q = new D(active.filled)
    if (simulate && !active.cancelReason) {
      const first = floor(new D(o.size).div(2), s.plan.book.rules.stepSize)
      q = q.isZero() && first.gt(0) ? first : new D(o.size)
    }
    r = {
      clientId: o.clientId,
      orderId: 'sim-' + o.clientId,
      filled: q.toFixed(),
      average: q.gt(0) ? o.price : '0',
      done: q.eq(o.size) || !!active.cancelReason,
    }
  }
  check(
    r.clientId === o.clientId && (!active.orderId || r.orderId === active.orderId) && !!r.orderId,
    'Status does not match journal owner',
  )
  if (!active.orderId) write({ type: 'ack', clientId: o.clientId, orderId: r.orderId })
  if (r.done && new D(r.filled).lt(o.size) && !active.cancelReason && !s.stopping)
    write({ type: 'stop', reason: 'venue closed clip' })
  write({ type: 'progress', receipt: r })
}
async function remove(s: State, a: Adapter, write: Write, reason: string) {
  if (reason !== 'repeg' && !s.stopping) write({ type: 'stop', reason })
  const active = s.open
  if (!active) return
  // Re-read by exact order ID and verify the venue client ID before every cancel, including retries.
  await reconcile(s, a, write, false)
  if (!s.open) return
  const { order, orderId } = s.open
  check(
    orderId && order.clientId.startsWith(s.config.clientIdPrefix ?? 'icb-'),
    'Order ownership unresolved',
  )
  write({ type: 'cancel-intent', clientId: order.clientId, orderId, reason })
  if (s.live) await a.cancel(order, orderId)
  write({ type: 'cancel-receipt', clientId: order.clientId, orderId })
  await reconcile(s, a, write, false)
  check(!s.open, 'Cancellation pending; resume to reconcile')
}
function safeExposure(s: State, b: Book, size: string, price: string, others: Map<string, State>) {
  const value = checkClip(size, price, b)
  if (!s.live) return
  check(['USD', 'USDT', 'USDC'].includes(b.rules.quote), 'USD caps require a USD, USDT or USDC quote')
  check(value.lte(s.plan.maxClipNotional), 'Maximum clip notional exceeded')
  check(
    new D(s.value).plus(new D(s.remaining).mul(price).mul(b.rules.multiplier)).lte(s.plan.maxTotalNotional),
    'Maximum total notional exceeded',
  )
  if (s.config.totalNotional !== undefined && s.config.side === 'buy') {
    check(new D(s.value).plus(value).lte(s.config.totalNotional), 'Target notional exhausted')
  }
  let open = 0
  for (const other of others.values())
    if (other.live && other.open && other.config.exchange === s.config.exchange) open++
  check(open < (s.config.maxOpenOrders ?? 1), 'Maximum journaled open orders reached')
}
async function cycle(s: State, a: Adapter, write: Write, others: Map<string, State>, initial?: Book) {
  const c = s.config
  const deadline = s.started + (c.maxDurationSec ?? 300) * 1000
  async function stop(reason: string) {
    await remove(s, a, write, reason)
    summary(s, write, reason, true)
  }
  if (s.stopping || Date.now() >= deadline) {
    await stop(s.stopping ?? 'duration')
    return
  }
  if (s.open?.cancelReason) await remove(s, a, write, s.open.cancelReason)
  else if (s.open) await reconcile(s, a, write, true)
  if (s.stopping) {
    await stop(s.stopping)
    return
  }
  if (s.remaining === '0') {
    summary(s, write, 'filled', true)
    return
  }
  let b: Book
  try {
    b = initial ?? (await a.snapshot(c))
  } catch (e) {
    if (s.open) await stop('public data unavailable')
    throw e
  }
  if (b.rules.multiplier !== s.plan.book.rules.multiplier || b.rules.quote !== s.plan.book.rules.quote) {
    await stop('instrument units changed')
    return
  }
  const price = computePegPrice(c, b)
  if (outside(c, price, s.plan.bound)) {
    write({ type: 'decision', decision: 'outside bound', price, bound: s.plan.bound })
    await stop('price bound')
    return
  }
  if (s.open) {
    const old = s.open.order.price
    const invalid =
      !new D(old).mod(tickAt(new D(old), b.rules)).isZero() ||
      (c.postOnly && (c.side === 'buy' ? new D(old).gte(b.ask) : new D(old).lte(b.bid)))
    if (!invalid && !shouldRepeg(c, old, price, b)) {
      write({ type: 'decision', decision: 'hold', price, bound: s.plan.bound })
      return
    }
    if (s.repegs >= (c.maxRepegs ?? 20)) {
      await stop('repeg limit')
      return
    }
    write({ type: 'decision', decision: 'repeg', price, bound: s.plan.bound })
    await remove(s, a, write, 'repeg')
    // A fill can race cancellation, including a fill of the entire final clip.
    if (s.remaining === '0') {
      summary(s, write, 'filled', true)
      return
    }
    // Refresh again after cancellation before submitting the replacement.
    return
  }
  const size = new D(s.plan.clips[s.clip]).minus(s.clipFilled).toFixed()
  try {
    safeExposure(s, b, size, price, others)
  } catch (e) {
    if (!(e instanceof InputError)) throw e
    summary(s, write, e.message, true)
    return
  }
  if (Date.now() >= deadline) {
    await stop('duration')
    return
  }
  const clipValue = new D(size).mul(price).mul(b.rules.multiplier)
  const projected = new D(s.value).plus(new D(s.remaining).mul(price).mul(b.rules.multiplier))
  write({
    type: 'decision',
    decision: 'lot, minimum and price checks passed',
    price,
    bound: s.plan.bound,
    exposure: {
      clip: clipValue.toFixed(),
      clipCap: s.plan.maxClipNotional,
      total: projected.toFixed(),
      totalCap: s.plan.maxTotalNotional,
      withinCaps: clipValue.lte(s.plan.maxClipNotional) && projected.lte(s.plan.maxTotalNotional),
    },
  })
  const prefix = c.clientIdPrefix ?? 'icb-'
  const length = c.exchange === 'kraken' && c.market === 'spot' ? 18 : c.exchange === 'gateio' ? 26 : 32
  const clientId = (prefix + randomBytes(24).toString('base64url')).slice(0, length)
  const order: Order = {
    exchange: c.exchange,
    market: c.market,
    symbol: c.symbol,
    side: c.side,
    price,
    size,
    clientId,
    postOnly: c.postOnly ?? false,
    multiplier: b.rules.multiplier,
  }
  write({ type: 'intent', order, clip: s.clip })
  const orderId = s.live ? await a.place(order) : 'sim-' + clientId
  check(typeof orderId === 'string' && orderId.length > 0, 'Missing order acknowledgement')
  write({ type: 'ack', clientId, orderId })
}

export async function runIceberg(input: Config, options: ExecutionOptions = {}): Promise<State> {
  const c = cleanConfig(input),
    runId = options.runId ?? randomUUID(),
    live = options.live === true
  validateRunId(runId)
  const a = options.adapter ?? createAdapters()[c.exchange],
    journal = options.journal ?? new IcebergJournal()
  authorize(c, options, a)
  const max = options.maxCycles ?? Infinity
  check(options.maxCycles === undefined || (Number.isSafeInteger(max) && max > 0), 'Invalid max cycles')
  for (let n = 1; ; n++) {
    const state = await journal.transaction(async (states, append) => {
      let s = states.get(runId),
        initial: Book | undefined
      if (s)
        check(isDeepStrictEqual(s.config, c) && s.live === live, 'Run config or mode differs from journal')
      else {
        initial = await a.snapshot(c)
        const plan = planIceberg(c, initial)
        if (live) {
          check(new D(plan.totalNotional).lte(plan.maxTotalNotional), 'Planned total exceeds cap')
          check(
            plan.clips.every((q) => checkClip(q, plan.anchor, initial!).lte(plan.maxClipNotional)),
            'Planned clip exceeds cap',
          )
        }
        const row = { runId, time: Date.now(), type: 'config' as const, config: c, plan, live }
        s = replay([row]).get(runId)!
        states.set(runId, s)
        append(row)
        options.onRecord?.(structuredClone(row))
      }
      if (s.terminal) return s
      const write = writer(s, append, options)
      await cycle(s, a, write, states, initial)
      if (!s.terminal && n >= max) {
        if (live) await remove(s, a, write, 'cycle limit')
        summary(s, write, 'cycle limit', live)
      }
      return s
    }, 15000)
    if (state.terminal || n >= max) return state
    const untilDeadline = state.started + (c.maxDurationSec ?? 300) * 1000 - Date.now()
    await sleep(Math.max(0, Math.min(untilDeadline, c.pollIntervalMs ?? 2000)))
  }
}
export async function cancelRunOrders(runId: string, options: ExecutionOptions = {}) {
  validateRunId(runId)
  const journal = options.journal ?? new IcebergJournal()
  return journal.transaction(async (states, append) => {
    const s = states.get(runId)
    check(s, 'Run ID not found')
    const preview = options.live !== true
    if (!preview) {
      check(s.live, 'Live cancel requires a live run')
      const a = options.adapter ?? createAdapters()[s.config.exchange]
      authorize(s.config, options, a)
      if (!s.terminal) {
        const write = writer(s, append, options)
        await remove(s, a, write, 'user cancel')
        summary(s, write, 'user cancel', true)
      }
    }
    return { runId, preview, open: s.open, filled: s.filled, remaining: s.remaining }
  }, 15000)
}
