import { readFileSync } from 'node:fs'
import { book, rules, check, dec, tickAt, InputError, type Adapter, type Instrument } from './model.js'

interface FixtureRow extends Instrument {
  bid: string
  ask: string
  tickSize: string
  stepSize: string
  multiplier: string
  minSize?: string | null
  minNotional?: string | null
  quote: string
  significantDigits?: number
}
export function fixtureAdapter(
  source: string | URL | FixtureRow[] = new URL('../fixtures/market.json', import.meta.url),
): Adapter {
  const data: FixtureRow[] = Array.isArray(source) ? source : JSON.parse(readFileSync(source, 'utf8'))
  const forbidden = (): never => {
    throw new InputError('Fixture supports dry-run only')
  }
  return {
    async snapshot(i) {
      const r = data.find(
        (x) => x.exchange === i.exchange && x.symbol === i.symbol && x.market === i.market,
      )
      check(r, 'Instrument absent from fixture')
      const limits = rules(r.tickSize, r.stepSize, r.multiplier, r.minSize, r.minNotional, r.quote)
      if (r.significantDigits) {
        limits.significantDigits = r.significantDigits
        limits.minPriceIncrement = limits.tickSize
        limits.tickSize = tickAt(dec(r.bid), limits).toFixed()
      }
      return book(r.bid, r.ask, limits)
    },
    authorize: forbidden,
    place: forbidden,
    cancel: forbidden,
    status: forbidden,
  }
}
