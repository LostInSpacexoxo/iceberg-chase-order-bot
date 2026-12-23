import type { CBAdvancedTradeClient, CBAdvancedTradeGlobalClient } from 'coinbase-api'
import { book, check, dec, positive, rules, safeNumber } from '../model.js'
import { id, receipt, terminal, type Client, type Venue } from './shared.js'

// The pinned Coinbase SDK automatically adds this identifier to orders and Global labels.
const nativeId = (id: string) => 'cbnode' + id
export function coinbaseSpot(client: Client<CBAdvancedTradeClient>): Venue {
  return {
    async snapshot({ symbol: product_id }) {
      const [{ pricebook: b }, r] = await Promise.all([
        client().getPublicProductBook({ product_id, limit: 1 }),
        client().getPublicProduct({ product_id }),
      ])
      check(r.product_id === product_id && r.product_type === 'SPOT', 'Expected Coinbase spot product')
      return book(
        b.bids[0]?.price,
        b.asks[0]?.price,
        rules(
          r.price_increment || r.quote_increment,
          r.base_increment,
          1,
          r.base_min_size,
          r.quote_min_size,
          r.quote_currency_id,
        ),
      )
    },
    async place(o) {
      const r = await client(true).submitOrder({
        product_id: o.symbol,
        client_order_id: nativeId(o.clientId),
        side: o.side === 'buy' ? 'BUY' : 'SELL',
        order_configuration: {
          limit_limit_gtc: { base_size: o.size, limit_price: o.price, post_only: o.postOnly },
        },
      })
      check(r.success, 'Coinbase order rejected')
      return id(r.success_response?.order_id)
    },
    async status(o, order_id) {
      const r = order_id
        ? (await client(true).getOrder({ order_id })).order
        : (await client(true).getOrders({ product_ids: [o.symbol] })).orders.find(
            (x) => x.client_order_id === nativeId(o.clientId),
          )
      check(r?.product_id === o.symbol, 'Coinbase order unresolved')
      return receipt(
        o,
        r.order_id,
        r.client_order_id,
        r.filled_size,
        r.average_filled_price,
        terminal(
          r.status,
          ['OPEN', 'PENDING', 'QUEUED', 'CANCEL_QUEUED'],
          ['FILLED', 'CANCELLED', 'EXPIRED', 'FAILED'],
        ),
        nativeId(o.clientId),
      )
    },
    async cancel(_o, oid) {
      const r = await client(true).cancelOrders({ order_ids: [oid] })
      check(
        r.results.some((x) => x.order_id === oid && x.success),
        'Coinbase cancellation unconfirmed',
      )
    },
  }
}
export function coinbasePerp(client: Client<CBAdvancedTradeGlobalClient>): Venue {
  return {
    async snapshot({ symbol: instrument_name }) {
      const [b, r] = await Promise.all([
        client().getOrderBook({ instrument_name, depth: 1 }),
        client().getInstrument({ instrument_name }),
      ])
      check(
        r.instrument_name === instrument_name &&
          r.future_type === 'linear' &&
          r.settlement_currency === 'USDC' &&
          r.settlement_period === 'perpetual',
        'Expected Global USDC linear perpetual',
      )
      // Global accepts amount in underlying units. Contract size is the fallback amount increment.
      const limits = rules(
        r.tick_size,
        r.qty_tick_size ?? r.contract_size,
        1,
        r.min_trade_amount,
        0,
        r.quote_currency,
      )
      limits.contractSize = positive(r.contract_size, 'contract size').toFixed()
      const steps = r.tick_size_steps
      if (steps)
        limits.tickSteps = (Array.isArray(steps) ? steps : [steps])
          .map((s) => ({
            above: dec(s.above_price).toFixed(),
            tick: positive(s.tick_size, 'tier tick').toFixed(),
          }))
          .sort((a, b) => dec(a.above).cmp(b.above))
      return book(b.best_bid_price, b.best_ask_price, limits)
    },
    async place(o) {
      const p = {
        instrument_name: o.symbol,
        amount: safeNumber(o.size),
        price: safeNumber(o.price),
        type: 'limit' as const,
        label: nativeId(o.clientId),
        post_only: o.postOnly,
        reject_post_only: o.postOnly,
      }
      const r = o.side === 'buy' ? await client(true).submitBuy(p) : await client(true).submitSell(p)
      return id(r.order.order_id)
    },
    async status(o, order_id) {
      const r = order_id
        ? await client(true).getOrderState({ order_id })
        : (await client(true).getOrderStateByLabel({ currency: 'USDC', label: nativeId(o.clientId) })).find(
            (x) => x.label === nativeId(o.clientId),
          )
      check(r?.instrument_name === o.symbol, 'Global order unresolved')
      return receipt(
        o,
        r.order_id,
        r.label,
        r.filled_amount,
        r.average_price,
        terminal(r.order_state, ['open', 'untriggered'], ['filled', 'cancelled', 'rejected']),
        nativeId(o.clientId),
      )
    },
    async cancel(_o, order_id) {
      const r = await client(true).cancelOrder({ order_id })
      check(r.order_id === order_id, 'Global cancellation unconfirmed')
    },
  }
}
