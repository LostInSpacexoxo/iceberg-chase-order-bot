import type { SpotClient, FuturesClient } from 'kucoin-api'
import { book, check, rules, safeNumber } from '../model.js'
import { average, id, receipt, type Client, type Venue } from './shared.js'

export function kucoinSpot(client: Client<SpotClient>): Venue {
  return {
    async snapshot({ symbol }) {
      const [{ data: b }, { data: r }] = await Promise.all([
        client().getTicker({ symbol }),
        client().getSymbol({ symbol }),
      ])
      check(r.symbol === symbol, 'KuCoin pair mismatch')
      return book(
        b.bestBid,
        b.bestAsk,
        rules(r.priceIncrement, r.baseIncrement, 1, r.baseMinSize, r.minFunds, r.quoteCurrency),
      )
    },
    async place(o) {
      return id(
        (
          await client(true).submitHFOrder({
            symbol: o.symbol,
            clientOid: o.clientId,
            type: 'limit',
            side: o.side,
            size: o.size,
            price: o.price,
            postOnly: o.postOnly,
          })
        ).data.orderId,
      )
    },
    async status(o, orderId) {
      const { data: r } = orderId
        ? await client(true).getHFOrderDetailsByOrderId({ symbol: o.symbol, orderId })
        : await client(true).getHFOrderDetailsByClientOid({ symbol: o.symbol, clientOid: o.clientId })
      check(r.symbol === o.symbol && typeof r.active === 'boolean', 'Invalid KuCoin spot status')
      return receipt(o, r.id, r.clientOid, r.dealSize, average(r.dealFunds, r.dealSize), !r.active)
    },
    async cancel(o, orderId) {
      const { data } = await client(true).cancelHFOrder({ symbol: o.symbol, orderId })
      check(data.orderId === orderId, 'KuCoin spot cancellation unconfirmed')
    },
  }
}
export function kucoinPerp(client: Client<FuturesClient>): Venue {
  return {
    async snapshot({ symbol }) {
      const [{ data: b }, { data: r }] = await Promise.all([
        client().getTicker({ symbol }),
        client().getSymbol({ symbol }),
      ])
      check(
        r.symbol === symbol && !r.isInverse && r.settleCurrency === 'USDT' && !r.expireDate,
        'Expected KuCoin USDT perpetual',
      )
      return book(
        b.bestBidPrice,
        b.bestAskPrice,
        rules(r.tickSize, r.lotSize, r.multiplier, r.lotSize, 0, 'USDT'),
      )
    },
    async place(o) {
      return id(
        (
          await client(true).submitOrder({
            symbol: o.symbol,
            clientOid: o.clientId,
            type: 'limit',
            side: o.side,
            size: safeNumber(o.size),
            price: o.price,
            postOnly: o.postOnly,
            leverage: 1,
          })
        ).data.orderId,
      )
    },
    async status(o, orderId) {
      const { data: r } = orderId
        ? await client(true).getOrderByOrderId({ orderId })
        : await client(true).getOrderByClientOrderId({ clientOid: o.clientId })
      check(r.symbol === o.symbol && typeof r.isActive === 'boolean', 'Invalid KuCoin futures status')
      return receipt(
        o,
        r.id,
        r.clientOid,
        r.dealSize,
        average(r.dealValue, r.dealSize, o.multiplier),
        !r.isActive,
      )
    },
    async cancel(_o, orderId) {
      const { data } = await client(true).cancelOrderById({ orderId })
      check(data.cancelledOrderIds.includes(orderId), 'KuCoin futures cancellation unconfirmed')
    },
  }
}
