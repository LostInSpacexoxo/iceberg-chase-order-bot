import { getOrderIdPrefix, type SpotClient, type FuturesClient } from '@siebly/htx-api'
import { book, check, rules, unit } from '../model.js'
import { id, receipt, terminal, average, type Client, type Venue } from './shared.js'

const nativeId = (id: string) => getOrderIdPrefix() + id
export function htxSpot(client: Client<SpotClient>, env: NodeJS.ProcessEnv): Venue {
  return {
    async snapshot({ symbol }) {
      const [{ tick: b }, { data: list }] = await Promise.all([
        client().getMarketDepth({ symbol, type: 'step0' }),
        client().getMarketSymbolsSettings({ symbols: symbol }),
      ])
      const r = list.find((x) => x.symbol === symbol)
      check(r && r.qc, 'HTX symbol unavailable')
      return book(
        b.bids[0]?.[0],
        b.asks[0]?.[0],
        rules(unit(r.pp!), unit(r.ap!), 1, r.lominoa ?? r.minoa, r.minov, r.qc.toUpperCase()),
      )
    },
    async place(o) {
      return id(
        (
          await client(true).submitOrder({
            'account-id': env.HTX_ACCOUNT_ID!,
            symbol: o.symbol,
            amount: o.size,
            price: o.price,
            type: o.postOnly ? `${o.side}-limit-maker` : `${o.side}-limit`,
            'client-order-id': nativeId(o.clientId),
          })
        ).data,
      )
    },
    async status(o, orderId) {
      const { data: r } = orderId
        ? await client(true).getOrder({ orderId })
        : await client(true).getOrderByClientId({ clientOrderId: nativeId(o.clientId) })
      check(r.symbol === o.symbol, 'HTX symbol mismatch')
      return receipt(
        o,
        r.id,
        r['client-order-id'],
        r['field-amount'],
        average(r['field-cash-amount'], r['field-amount']),
        terminal(
          r.state,
          ['submitted', 'partial-filled', 'created', 'canceling'],
          ['filled', 'partial-canceled', 'canceled'],
        ),
        nativeId(o.clientId),
      )
    },
    async cancel(o, orderId) {
      const { data } = await client(true).cancelOrderById({ orderId, symbol: o.symbol })
      check(data === orderId, 'HTX spot cancellation unconfirmed')
    },
  }
}
export function htxPerp(client: Client<FuturesClient>): Venue {
  return {
    async snapshot({ symbol: contract_code }) {
      const [{ tick: b }, { data: list }] = await Promise.all([
        client().getLinearSwapMarketDepth({ contract_code, type: 'step0' }),
        client().getLinearSwapContractInfo({ contract_code }),
      ])
      const r = list.find((x) => x.contract_code === contract_code)
      check(r && contract_code.endsWith('-USDT') && r.business_type === 'swap', 'Expected HTX USDT swap')
      return book(b.bids[0]?.[0], b.asks[0]?.[0], rules(r.price_tick, 1, r.contract_size, 1, 0, 'USDT'))
    },
    async place(o) {
      const { data: r } = await client(true).submitMultiAssetOrder({
        contract_code: o.symbol,
        margin_mode: 'cross',
        position_side: 'both',
        side: o.side,
        type: o.postOnly ? 'post_only' : 'limit',
        price: o.price,
        volume: o.size,
        client_order_id: o.clientId,
      })
      return id(r.order_id)
    },
    async status(o, order_id) {
      const { data: r } = await client(true).getMultiAssetOrderInfo({
        contract_code: o.symbol,
        ...(order_id ? { order_id } : { client_order_id: o.clientId }),
      })
      check(r.contract_code === o.symbol, 'HTX contract mismatch')
      return receipt(
        o,
        r.order_id,
        r.client_order_id,
        r.trade_volume,
        r.trade_avg_price,
        terminal(
          r.state,
          ['1', '2', '3', '4', '11', 'submitted', 'partial_filled'],
          ['5', '6', '7', 'filled', 'canceled', 'partial_canceled'],
        ),
      )
    },
    async cancel(o, order_id) {
      const { data } = await client(true).cancelMultiAssetOrder({ contract_code: o.symbol, order_id })
      check(data.order_id === order_id, 'HTX futures cancellation unconfirmed')
    },
  }
}
