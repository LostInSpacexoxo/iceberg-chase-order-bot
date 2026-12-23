import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, appendFileSync, readFileSync, rmSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  fixtureAdapter,
  planIceberg,
  computePegPrice,
  runIceberg,
  cancelRunOrders,
  IcebergJournal,
} from '../dist/index.js'
import { shouldRepeg } from '../dist/planner.js'

const c = {
  exchange: 'gateio',
  market: 'spot',
  symbol: 'BTC_USDT',
  side: 'buy',
  totalSize: '0.003',
  clipSize: '0.001',
  pollIntervalMs: 0,
}
const adapter = fixtureAdapter()
const b = await adapter.snapshot(c)
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'iceberg-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return { adapter, journal: new IcebergJournal(join(dir, 'log')), runId: 'demo' }
}
function live(t) {
  const orders = [],
    cancelled = []
  const a = {
    snapshot: () => adapter.snapshot(c),
    authorize() {},
    async place(o) {
      orders.push(o)
      return o.clientId
    },
    async status(o) {
      return {
        clientId: o.clientId,
        orderId: o.clientId,
        filled: '0',
        average: '0',
        done: cancelled.includes(o.clientId),
      }
    },
    async cancel(o, id) {
      cancelled.push(id)
    },
  }
  return { opts: { ...setup(t), adapter: a, live: true, confirm: true }, orders, cancelled, a }
}
test('exact size/notional, contract multiplier, rounding and seeded variance', () => {
  const plan = planIceberg(
    { ...c, totalSize: undefined, totalNotional: '192.01', clipSize: undefined, clipNotional: '64' },
    b,
  )
  assert.deepEqual(plan.clips, ['0.001', '0.001', '0.001'])
  const perp = { ...b, rules: { ...b.rules, stepSize: '0.1', minSize: '0.1', multiplier: '0.0001' } }
  assert.deepEqual(planIceberg({ ...c, totalSize: '1.21', clipSize: '0.65' }, perp).clips, ['0.6', '0.6'])
  const config = { ...c, clipVariancePct: '25', seed: 'example' }
  const p = planIceberg(config, b)
  assert.deepEqual(p.clips, planIceberg(config, b).clips)
  assert.notDeepEqual(p.clips, planIceberg({ ...config, seed: 'other' }, b).clips)
  assert.throws(() => planIceberg({ ...c, clipSize: '0.000001' }, b), /minimum/)
  assert.throws(() => planIceberg({ ...c, limitPrice: '63000' }, b), /outside/)
})
test('side-aware prices, post-only, price dependent precision and hysteresis', () => {
  assert.equal(computePegPrice({ ...c, peg: 'mid' }, b), '64000.5')
  assert.equal(computePegPrice({ ...c, peg: 'passive' }, b), '63999.9')
  assert.equal(computePegPrice({ ...c, side: 'sell', peg: 'passive', offsetBps: '1' }, b), '64007.5')
  const narrow = { ...b, ask: '64000.05', mid: '64000.025' }
  assert.equal(computePegPrice({ ...c, side: 'sell', postOnly: true, peg: 'mid' }, narrow), '64000.1')
  assert.equal(
    planIceberg({ ...c, side: 'sell', maxChaseBps: '10', limitPrice: '64000' }, b).bound,
    '64000',
  )
  const hb = {
    ...b,
    bid: '1234.516',
    ask: '1234.6',
    rules: { ...b.rules, tickSize: '0.001', significantDigits: 5 },
  }
  assert.equal(computePegPrice(c, hb), '1234.5')
  assert.equal(shouldRepeg({ ...c, repegBps: 5 }, '64000', '64001', b), false)
  assert.equal(shouldRepeg({ ...c, repegTicks: 2 }, '64000', '64000.2', b), true)
})
test('dry resume carries partial fills, repairs torn tail, terminal replay is idempotent', async (t) => {
  const opts = setup(t)
  const s = await runIceberg(c, { ...opts, maxCycles: 2 })
  assert.equal(s.filled, '0.0005')
  assert.ok(s.open)
  assert.equal((await cancelRunOrders(opts.runId, opts)).preview, true)
  await assert.rejects(runIceberg({ ...c, side: 'sell' }, opts), /differs/)
  appendFileSync(opts.journal.path, '{"partial')
  const final = await runIceberg(c, opts)
  assert.equal(final.reason, 'filled')
  assert.equal(final.average, '64000')
  assert.equal(final.remaining, '0')
  const before = readFileSync(opts.journal.path, 'utf8')
  assert.deepEqual(await runIceberg(c, opts), final)
  assert.equal(readFileSync(opts.journal.path, 'utf8'), before)
})
test('live preflight caps, mode gates and allowlists precede placement', async (t) => {
  const { opts, orders } = live(t)
  for (const [cfg, extra] of [
    [c, { confirm: false }],
    [{ ...c, maxClipNotional: '63' }, {}],
    [{ ...c, maxTotalNotional: '191' }, {}],
    [{ ...c, allowSymbols: ['ETH'] }, {}],
    [{ ...c, allowExchanges: ['htx'] }, {}],
  ]) {
    await assert.rejects(runIceberg(cfg, { ...opts, ...extra }))
  }
  assert.equal(orders.length, 0)
})
test('cancel reconciles final fill before replacing remaining clip at a fresh peg', async (t) => {
  const { opts, orders, cancelled, a } = live(t)
  let polls = 0
  a.snapshot = async () => (++polls === 1 ? b : { ...b, bid: '64001', ask: '64002', mid: '64001.5' })
  a.status = async (o) => {
    const first = o === orders[0] || o.clientId === orders[0].clientId
    const done = cancelled.includes(o.clientId) || !first
    return {
      clientId: o.clientId,
      orderId: o.clientId,
      done,
      filled: first ? (done ? '0.0006' : '0.0004') : o.size,
      average: o.price,
    }
  }
  const s = await runIceberg({ ...c, totalSize: '0.001' }, opts)
  assert.equal(s.repegs, 1)
  assert.deepEqual(
    orders.map((o) => o.size),
    ['0.001', '0.0004'],
  )
  assert.deepEqual(cancelled, [orders[0].clientId])
  assert.equal(s.average, '64000.4')
})
test('bound stops and cancels outstanding clip, never places beyond the ceiling', async (t) => {
  const { opts, a, orders, cancelled } = live(t)
  a.snapshot = async () => (orders.length ? { ...b, bid: '64400', ask: '64401' } : b)
  const s = await runIceberg(c, opts)
  assert.equal(s.reason, 'price bound')
  assert.equal(orders.length, 1)
  assert.equal(cancelled.length, 1)
})
test('uncertain placement resumes by client ID, blocks overlapping orders, refuses foreign receipts', async (t) => {
  const { opts, a, orders, cancelled } = live(t)
  a.place = async (o) => {
    orders.push(o)
    throw new Error('ambiguous ack')
  }
  await assert.rejects(runIceberg(c, opts), /ambiguous/)
  assert.equal((await cancelRunOrders(opts.runId, { journal: opts.journal })).open.orderId, undefined)
  const other = await runIceberg(c, { ...opts, runId: 'other' })
  assert.match(other.reason, /open orders/)
  const status = a.status
  a.status = async (o) => ({ ...(await status(o)), clientId: 'unrelated' })
  await assert.rejects(cancelRunOrders(opts.runId, opts), /match/)
  assert.deepEqual(cancelled, [])
  a.status = status
  await cancelRunOrders(opts.runId, opts)
  assert.deepEqual(cancelled, [orders[0].clientId])
  assert.equal((await runIceberg(c, opts)).terminal, true)
  assert.equal(orders.length, 1)
})
test('concurrent writer blocked, dead local PID lock recovered', async (t) => {
  const { journal } = setup(t)
  await journal.transaction(async () => {
    await assert.rejects(
      new IcebergJournal(journal.path).transaction(async () => {}),
      /busy/,
    )
  })
  writeFileSync(journal.path + '.lock', JSON.stringify({ host: hostname(), pid: 2147483647 }))
  await journal.transaction(async (states) => assert.equal(states.size, 0))
})
test('planner reserves a tradable last clip when the nominal slice leaves dust', () => {
  const rules = { ...b.rules, stepSize: '0.0001', minSize: '0.0003' }
  assert.deepEqual(planIceberg({ ...c, totalSize: '0.0011', clipSize: '0.001' }, { ...b, rules }).clips, [
    '0.0008',
    '0.0003',
  ])
})
test('repeg and clock limits cancel once before termination', async (t) => {
  for (const reason of ['repeg limit', 'duration']) {
    const { opts, orders, a, cancelled } = live(t)
    let offset = 0
    const base = Date.now()
    const clock = t.mock.method(Date, 'now', () => base + offset)
    a.snapshot = async () => (orders.length ? { ...b, bid: '64001', ask: '64002' } : b)
    const final = await runIceberg(
      { ...c, maxRepegs: 0, maxDurationSec: 1 },
      {
        ...opts,
        onRecord(r) {
          if (r.type === 'ack' && reason === 'duration') offset = 1001
        },
      },
    )
    clock.mock.restore()
    assert.equal(final.reason, reason)
    assert.equal(cancelled.length, 1)
  }
})
test('a venue rejection with an unfilled remainder stops further placements', async (t) => {
  const { opts, a, orders } = live(t)
  a.status = async (o) => ({
    clientId: o.clientId,
    orderId: o.clientId,
    filled: '0',
    average: '0',
    done: true,
  })
  const final = await runIceberg(c, opts)
  assert.equal(final.reason, 'venue closed clip')
  assert.equal(orders.length, 1)
})
