import { createHash } from 'node:crypto'
import { D, book, check, dec, exchanges, floor, positive, tickAt } from './model.js'
import type { Amount, Book, Instrument, Side } from './model.js'

export interface Config extends Instrument {
  side: Side
  totalSize?: Amount
  totalNotional?: Amount
  clipSize?: Amount
  clipNotional?: Amount
  clipVariancePct?: Amount
  seed?: string
  peg?: 'best' | 'mid' | 'passive'
  offsetTicks?: Amount
  offsetBps?: Amount
  postOnly?: boolean
  limitPrice?: Amount
  maxChaseBps?: Amount
  repegBps?: Amount
  repegTicks?: Amount
  pollIntervalMs?: number
  maxRepegs?: number
  maxDurationSec?: number
  maxClipNotional?: Amount
  maxTotalNotional?: Amount
  maxOpenOrders?: number
  allowExchanges?: string[]
  allowSymbols?: string[]
  clientIdPrefix?: string
}
export function validate(c: Config) {
  check(
    exchanges.includes(c.exchange) &&
      ['spot', 'perp'].includes(c.market) &&
      typeof c.symbol === 'string' &&
      /^[A-Za-z0-9@._:/-]{1,80}$/.test(c.symbol),
    'Invalid instrument',
  )
  check(c.side === 'buy' || c.side === 'sell', 'Choose buy or sell')
  check(['best', 'mid', 'passive'].includes(c.peg ?? 'best'), 'Invalid peg')
  for (const [a, b] of [
    [c.totalSize, c.totalNotional],
    [c.clipSize, c.clipNotional],
  ]) {
    check((a === undefined) !== (b === undefined), 'Choose one size or notional for both target and clip')
    positive(a ?? b, 'size or notional')
  }
  for (const [a, b] of [
    [c.offsetTicks, c.offsetBps],
    [c.repegTicks, c.repegBps],
  ])
    check(a === undefined || b === undefined, 'Choose ticks or bps')
  for (const n of [c.offsetTicks, c.offsetBps, c.repegBps, c.repegTicks, c.clipVariancePct, c.maxChaseBps])
    if (n !== undefined) check(dec(n).gte(0), 'Negative pricing parameter')
  for (const n of [c.offsetTicks, c.repegTicks])
    if (n !== undefined) check(dec(n).isInteger(), 'Ticks must be integral')
  check(
    dec(c.clipVariancePct ?? 0).lt(100) && dec(c.maxChaseBps ?? 50).lt(10000),
    'Invalid variance or chase range',
  )
  for (const n of [c.limitPrice, c.maxClipNotional, c.maxTotalNotional])
    if (n !== undefined) positive(n, 'price or cap')
  for (const [n, min] of [
    [c.pollIntervalMs, 0],
    [c.maxRepegs, 0],
    [c.maxDurationSec, 1],
    [c.maxOpenOrders, 1],
  ] as const) {
    if (n !== undefined)
      check(Number.isSafeInteger(n) && n >= min && n <= 2147483647, 'Invalid execution limit')
  }
  check(
    /^[A-Za-z0-9_-]{1,8}$/.test(c.clientIdPrefix ?? 'icb-'),
    'Client ID prefix must be 1–8 ASCII letters, digits, underscores or hyphens',
  )
}
export function computePegPrice(
  c: Pick<Config, 'side' | 'peg' | 'offsetTicks' | 'offsetBps' | 'postOnly'>,
  b: Book,
): string {
  const buy = c.side === 'buy'
  let p = new D(c.peg === 'mid' ? b.mid : buy ? b.bid : b.ask)
  const ticks = c.offsetTicks ?? (c.peg === 'passive' && c.offsetBps === undefined ? 1 : 0)
  const offset = c.offsetBps !== undefined ? p.mul(c.offsetBps).div(10000) : tickAt(p, b.rules).mul(ticks)
  p = buy ? p.minus(offset) : p.plus(offset)
  const round = (p: InstanceType<typeof D>) => {
    const tick = tickAt(p, b.rules)
    return p
      .div(tick)
      .toDecimalPlaces(0, buy ? D.ROUND_FLOOR : D.ROUND_CEIL)
      .mul(tick)
  }
  p = round(p)
  if (c.postOnly && (buy ? p.gte(b.ask) : p.lte(b.bid))) p = round(new D(buy ? b.bid : b.ask))
  check(p.gt(0), 'Nonpositive peg')
  return p.toFixed()
}
export function outside(c: Config, price: string, bound: string) {
  return c.side === 'buy' ? new D(price).gt(bound) : new D(price).lt(bound)
}
export function shouldRepeg(c: Config, from: string, to: string, b: Book) {
  const diff = new D(from).minus(to).abs()
  if (diff.isZero()) return false
  const ticks = diff.gte(tickAt(new D(to), b.rules).mul(c.repegTicks ?? 1))
  const bps = diff.mul(10000).gte(new D(from).mul(c.repegBps ?? 5))
  return c.repegTicks !== undefined ? ticks : c.repegBps !== undefined ? bps : ticks || bps
}
export function checkClip(size: string, price: string, b: Book) {
  const q = positive(size, 'clip size'),
    value = q.mul(price).mul(b.rules.multiplier)
  check(
    q.mod(b.rules.stepSize).isZero() && q.gte(b.rules.minSize) && value.gte(b.rules.minNotional),
    'Rounded clip violates market lot or minimum',
  )
  return value
}
export function planIceberg(c: Config, b: Book) {
  validate(c)
  b = book(b.bid, b.ask, b.rules)
  const anchor = computePegPrice(c, b),
    r = b.rules,
    unitValue = new D(anchor).mul(r.multiplier)
  const target = floor(
    c.totalSize === undefined ? dec(c.totalNotional).div(unitValue) : dec(c.totalSize),
    r.stepSize,
  )
  const nominal = c.clipSize === undefined ? dec(c.clipNotional).div(unitValue) : dec(c.clipSize)
  const buy = c.side === 'buy'
  const chase = new D(anchor).mul(new D(1).plus(dec(c.maxChaseBps ?? 50).div(buy ? 10000 : -10000)))
  const bound = (buy ? D.min(chase, c.limitPrice ?? chase) : D.max(chase, c.limitPrice ?? chase)).toFixed()
  check(!outside(c, anchor, bound), 'Initial peg outside price bound')
  check(target.gt(0), 'Target below one lot')
  const minimum = D.max(r.stepSize, r.minSize, new D(r.minNotional).div(unitValue))
    .div(r.stepSize)
    .ceil()
    .mul(r.stepSize)
  const variance = dec(c.clipVariancePct ?? 0)
  const clips: string[] = []
  let remaining = target
  while (remaining.gt(0)) {
    check(clips.length < 100000, 'Schedule exceeds 100000 clips')
    let quantity = nominal
    if (variance.gt(0)) {
      const sample = createHash('sha256')
        .update((c.seed ?? 'iceberg') + '/' + clips.length)
        .digest()
        .readUInt32BE()
      quantity = nominal.mul(new D(sample).div(4294967295).mul(2).minus(1).mul(variance).div(100).plus(1))
    }
    if (variance.gt(0) && nominal.gte(minimum)) quantity = D.max(minimum, quantity)
    let rounded = floor(D.min(remaining, quantity), r.stepSize)
    const tail = remaining.minus(rounded)
    if (tail.gt(0) && tail.lt(minimum)) rounded = remaining.minus(minimum)
    const size = rounded.toFixed()
    checkClip(size, anchor, b)
    clips.push(size)
    remaining = remaining.minus(size)
  }
  return {
    anchor,
    bound,
    totalSize: target.toFixed(),
    totalNotional: target.mul(unitValue).toFixed(),
    clips,
    maxClipNotional: dec(c.maxClipNotional ?? 250).toFixed(),
    maxTotalNotional: dec(c.maxTotalNotional ?? 1000).toFixed(),
    book: b,
  }
}
export type Plan = ReturnType<typeof planIceberg>
