import { Decimal } from 'decimal.js'

export const D = Decimal.clone({ precision: 80 })
export type Amount = string | number
export const exchanges = ['gateio', 'kucoin', 'coinbase', 'hyperliquid', 'kraken', 'htx'] as const
export type Exchange = (typeof exchanges)[number]
export type Market = 'spot' | 'perp'
export type Side = 'buy' | 'sell'
export interface Instrument {
  exchange: Exchange
  market: Market
  symbol: string
}
export interface Rules {
  tickSize: string
  stepSize: string
  multiplier: string
  minSize: string
  minNotional: string
  // Hyperliquid limits prices to five significant digits, with an integer-price exception.
  significantDigits?: number
  minPriceIncrement?: string
  contractSize?: string
  tickSteps?: { above: string; tick: string }[]
  quote: string
}
export interface Book {
  bid: string
  ask: string
  spread: string
  mid: string
  rules: Rules
}
export interface Order extends Instrument {
  clientId: string
  price: string
  size: string
  side: Side
  postOnly: boolean
  multiplier: string
}
export interface Receipt {
  orderId: string
  clientId: string
  filled: string
  average: string
  done: boolean
}
export interface Adapter {
  snapshot(i: Instrument): Promise<Book>
  place(o: Order): Promise<string>
  status(o: Order, id?: string): Promise<Receipt>
  cancel(o: Order, id: string): Promise<void>
  authorize(i: Instrument): void
}
export class InputError extends Error {}
export function check(value: unknown, message: string): asserts value {
  if (!value) throw new InputError(message)
}
export function dec(x: unknown, name = 'decimal', precision = 38) {
  check(
    (typeof x === 'string' || typeof x === 'number') && /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(String(x)),
    'Invalid ' + name,
  )
  const n = new D(x)
  check(n.isFinite() && Math.abs(n.e) <= 40 && n.sd() <= precision, 'Unsupported precision for ' + name)
  return n
}
export function positive(x: unknown, name: string) {
  const d = dec(x, name)
  check(d.gt(0), name + ' must be positive')
  return d
}
export function unit(places: number) {
  check(Number.isInteger(places) && places >= 0 && places <= 30, 'Invalid market precision')
  return new D(10).pow(-places).toFixed()
}
export function rules(
  tick: unknown,
  step: unknown,
  multiplier: unknown,
  min: unknown,
  funds: unknown,
  quote: string,
): Rules {
  function minimum(x: unknown) {
    const n = dec(x == null || x === '' ? 0 : x)
    check(n.gte(0), 'Negative market minimum')
    return n.toFixed()
  }
  return {
    tickSize: positive(tick, 'tick size').toFixed(),
    stepSize: positive(step, 'step size').toFixed(),
    multiplier: positive(multiplier, 'multiplier').toFixed(),
    minSize: minimum(min),
    minNotional: minimum(funds),
    quote,
  }
}
export function book(b: unknown, a: unknown, rules: Rules): Book {
  const bid = positive(b, 'best bid'),
    ask = positive(a, 'best ask')
  check(ask.gt(bid), 'Crossed or locked book')
  return {
    bid: bid.toFixed(),
    ask: ask.toFixed(),
    spread: ask.minus(bid).toFixed(),
    mid: ask.plus(bid).div(2).toFixed(),
    rules,
  }
}
export function floor(x: Decimal, step: string) {
  return x.div(step).floor().mul(step)
}
export function tickAt(x: Decimal, r: Rules) {
  if (r.significantDigits)
    return D.max(r.minPriceIncrement ?? r.tickSize, D.min(1, new D(10).pow(x.e - r.significantDigits + 1)))
  return (r.tickSteps ?? []).reduce((t, s) => (x.gte(s.above) ? new D(s.tick) : t), new D(r.tickSize))
}
export function safeNumber(x: string) {
  const n = Number(x)
  check(
    Number.isFinite(n) && new D(n).eq(x) && (!Number.isInteger(n) || Number.isSafeInteger(n)),
    'SDK number loses precision',
  )
  return n
}
