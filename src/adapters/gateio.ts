import type { RestClient } from 'gateio-api'
import { book, check, dec, rules, unit } from '../model.js'
import { average, id, receipt, terminal, type Client, type Venue } from './shared.js'

export function gateio(client: Client<RestClient>, perp: boolean): Venue {
  const settle = 'usdt'
  return {
    async snapshot({ symbol }) {
      const c = client()
      if (perp) {
        const [b, r] = await Promise.all([
          c.getFuturesOrderBook({ settle, contract: symbol, limit: 1 }),
          c.getFuturesContract({ settle, contract: symbol }),
        ])
        check(r.name === symbol && r.type === 'direct', 'Expected a USDT linear Gate contract')
        return book(
          b.bids[0]?.p,
          b.asks[0]?.p,
          rules(
            r.order_price_round,
            r.enable_decimal ? r.order_size_min : 1,
            r.quanto_multiplier,
            r.order_size_min,
            0,
            'USDT',
          ),
        )
      }
      const [b, r] = await Promise.all([
        c.getSpotOrderBook({ currency_pair: symbol, limit: 1 }),
        c.getSpotCurrencyPair({ currency_pair: symbol }),
      ])
      check(
        r.id === symbol && r.quote && r.precision !== undefined && r.amount_precision !== undefined,
        'Gate pair mismatch',
      )
      return book(
        b.bids[0]?.[0],
        b.asks[0]?.[0],
        rules(
          unit(r.precision),
          unit(r.amount_precision),
          1,
          r.min_base_amount,
          r.min_quote_amount,
          r.quote,
        ),
      )
    },
    async place(o) {
      const text = 't-' + o.clientId,
        tif = o.postOnly ? 'poc' : 'gtc'
      const result = perp
        ? await client(true).submitFuturesOrder({
            settle,
            contract: o.symbol,
            text,
            price: o.price,
            // Gate decimal mode accepts a string here; 1.8.0 declares only the legacy numeric form.
            // @ts-expect-error Pin this compatibility shim to the SDK declaration.
            size: dec(o.size)
              .mul(o.side === 'buy' ? 1 : -1)
              .toFixed(),
            tif,
          })
        : await client(true).submitSpotOrder({
            currency_pair: o.symbol,
            account: 'spot',
            side: o.side,
            type: 'limit',
            amount: o.size,
            price: o.price,
            text,
            time_in_force: tif,
          })
      return id(result.id)
    },
    async status(o, oid) {
      const text = 't-' + o.clientId,
        order_id = oid ?? text
      if (perp) {
        const r = await client(true).getFuturesOrder({ settle, order_id })
        check(r.contract === o.symbol, 'Gate contract mismatch')
        const q = dec(r.size).abs().minus(dec(r.left).abs()).toFixed()
        return receipt(o, r.id, r.text, q, r.fill_price, terminal(r.status, ['open'], ['finished']), text)
      }
      const r = await client(true).getSpotOrder({ currency_pair: o.symbol, order_id })
      check(r.currency_pair === o.symbol, 'Gate pair mismatch')
      return receipt(
        o,
        r.id,
        r.text,
        r.filled_amount,
        r.avg_deal_price || average(r.filled_total, r.filled_amount),
        terminal(r.status, ['open'], ['closed', 'cancelled']),
        text,
      )
    },
    async cancel(o, order_id) {
      const r = perp
        ? await client(true).cancelFuturesOrder({ settle, order_id })
        : await client(true).cancelSpotOrder({ currency_pair: o.symbol, order_id })
      check(id(r.id) === order_id, 'Gate cancellation unconfirmed')
    },
  }
}
