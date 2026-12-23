import { D, check, dec, positive } from '../model.js'
import type { Adapter, Order, Receipt } from '../model.js'

export type Venue = Omit<Adapter, 'authorize'>
export type Client<T> = (authenticated?: boolean) => T

export function id(x: unknown) {
  check(
    (typeof x === 'string' && x.length > 0) || (typeof x === 'number' && Number.isSafeInteger(x)),
    'Missing or imprecise venue order ID',
  )
  return String(x)
}
export function terminal(state: unknown, active: string[], finished: string[]) {
  check(active.includes(String(state)) || finished.includes(String(state)), 'Unknown order state')
  return finished.includes(String(state))
}
export function receipt(
  o: Order,
  oid: unknown,
  cid: unknown,
  filled: unknown,
  average: unknown,
  done: boolean,
  wireId = o.clientId,
): Receipt {
  check(cid === wireId, 'Venue client ID does not match journal intent')
  const q = dec(filled, 'cumulative fill')
  check(q.gte(0) && q.lte(o.size), 'Invalid cumulative fill')
  const avg = q.isZero() ? new D(0) : dec(average, 'average fill price', D.precision)
  check(q.isZero() || avg.gt(0), 'Invalid average fill price')
  return { orderId: id(oid), clientId: o.clientId, filled: q.toFixed(), average: avg.toFixed(), done }
}
export function average(value: unknown, filled: unknown, multiplier = '1') {
  return dec(filled).isZero() ? '0' : dec(value).div(dec(filled).mul(multiplier)).toFixed()
}
export function fillAverage(fills: { price: string | number; size: string | number }[], expected: string) {
  let qty = new D(0),
    value = new D(0)
  for (const f of fills) {
    const size = positive(f.size, 'fill size')
    qty = qty.plus(size)
    value = value.plus(size.mul(positive(f.price, 'fill price')))
  }
  check(qty.eq(expected), 'Fill history incomplete; retry reconciliation')
  return qty.isZero() ? '0' : value.div(qty).toFixed()
}
