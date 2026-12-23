import { createHash } from 'node:crypto'
import type { RestClient } from '@siebly/hyperliquid-api'
import { book, check, dec, rules, unit, tickAt } from '../model.js'
import { id, receipt, fillAverage, type Client, type Venue } from './shared.js'

const cloid = (cid: string) => '0x' + createHash('sha256').update(cid).digest('hex').slice(0, 32)
export function hyperliquid(client: Client<RestClient>, perp: boolean): Venue {
  return {
    async snapshot({ symbol }) {
      const c = client(),
        asset = await c.resolveAsset(symbol)
      check(
        asset.kind === (perp ? 'perp' : 'spot') && asset.szDecimals !== undefined,
        'Hyperliquid asset or market mismatch',
      )
      let quote = 'USDC'
      if (!perp) {
        const meta = await c.getSpotMetadata(),
          pair = meta.universe.find((x) => x.index + 10000 === asset.assetId)
        const token = meta.tokens.find((x) => x.index === pair?.tokens[1])
        check(token, 'Hyperliquid quote asset unavailable')
        quote = token.name
      }
      const b = await c.getOrderBook({ coin: asset.canonicalName })
      const limits = rules(unit((perp ? 6 : 8) - asset.szDecimals), unit(asset.szDecimals), 1, 0, 10, quote)
      limits.significantDigits = 5
      limits.minPriceIncrement = limits.tickSize
      limits.tickSize = tickAt(dec(b.levels[0][0]?.px), limits).toFixed()
      return book(b.levels[0][0]?.px, b.levels[1][0]?.px, limits)
    },
    async place(o) {
      const r = await client(true).submitLimitOrder({
        symbol: o.symbol,
        side: o.side,
        size: o.size,
        price: o.price,
        postOnly: o.postOnly,
        clientOrderId: cloid(o.clientId),
      })
      check(r.status === 'ok' && typeof r.response !== 'string', 'Hyperliquid order rejected')

      const s = r.response.data.statuses[0]
      check(s && !('error' in s), 'Hyperliquid order rejected')
      return id('resting' in s ? s.resting.oid : s.filled.oid)
    },
    async status(o, oid) {
      const wire = cloid(o.clientId),
        r = await client(true).getOrderStatus({ oid: oid ?? wire })
      check(r.status === 'order', 'Hyperliquid order unresolved')
      const s = r.order,
        item = s.order
      const done = s.status === 'filled' || /canceled$|rejected$/i.test(s.status)
      check(done || s.status === 'open', 'Unknown Hyperliquid order state')
      const q = s.status === 'filled' ? o.size : dec(item.origSz).minus(item.sz).toFixed()
      const fills =
        q === '0'
          ? []
          : (await client(true).getUserFills())
              .filter((x) => x.oid === item.oid)
              .map((x) => ({ price: x.px, size: x.sz }))
      return receipt(o, item.oid, item.cloid, q, fillAverage(fills, q), done, wire)
    },
    async cancel(o) {
      const r = await client(true).cancelOrdersByClientOrderId({
        cancels: [{ asset: o.symbol, cloid: cloid(o.clientId) }],
      })
      check(
        r.status === 'ok' && typeof r.response !== 'string' && r.response.data.statuses[0] === 'success',
        'Hyperliquid cancellation unconfirmed',
      )
    },
  }
}
