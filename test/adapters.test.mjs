import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getOrderIdPrefix } from '@siebly/htx-api'
import { createHash } from 'node:crypto'
import { createAdapters, fetchTopOfBook, fixtureAdapter } from '../dist/index.js'
import { readFileSync } from 'node:fs'

const market = JSON.parse(readFileSync(new URL('../fixtures/market.json', import.meta.url)))
const cid = 'icb-test',
  oid = '123',
  wire = '0x' + createHash('sha256').update(cid).digest('hex').slice(0, 32)
const env = Object.fromEntries(
  'GATEIO_API_KEY GATEIO_API_SECRET KUCOIN_API_KEY KUCOIN_API_SECRET KUCOIN_API_PASSPHRASE COINBASE_API_KEY COINBASE_API_SECRET KRAKEN_API_KEY KRAKEN_API_SECRET KRAKEN_FUTURES_API_KEY KRAKEN_FUTURES_API_SECRET HTX_API_KEY HTX_API_SECRET HTX_ACCOUNT_ID HYPERLIQUID_PRIVATE_KEY HYPERLIQUID_ACCOUNT_ADDRESS'
    .split(' ')
    .map((k) => [k, 'placeholder']),
)
const levels = { bids: [['100', '10']], asks: [['101', '8']] }
const data = (x) => ({ data: x }),
  result = (x) => ({ result: x })
// Each case contains the public reads and the exact single-order methods used by its pinned SDK.
function responses(e, m, s) {
  const perp = m === 'perp'
  switch (e) {
    case 'gateio':
      return perp
        ? {
            getFuturesOrderBook: { bids: [{ p: '100' }], asks: [{ p: '101' }] },
            getFuturesContract: {
              name: s,
              type: 'direct',
              order_price_round: '0.1',
              enable_decimal: true,
              order_size_min: '0.1',
              quanto_multiplier: '0.01',
            },
            submitFuturesOrder: { id: 123 },
            getFuturesOrder: {
              contract: s,
              id: 123,
              text: 't-' + cid,
              size: -2,
              left: -1,
              fill_price: '100',
              status: 'open',
            },
            cancelFuturesOrder: { id: 123 },
          }
        : {
            getSpotOrderBook: levels,
            getSpotCurrencyPair: {
              id: s,
              precision: 1,
              amount_precision: 2,
              min_base_amount: null,
              min_quote_amount: '',
              quote: 'USDT',
            },
            submitSpotOrder: { id: oid },
            getSpotOrder: {
              currency_pair: s,
              id: oid,
              text: 't-' + cid,
              filled_amount: '1',
              avg_deal_price: '100',
              status: 'open',
            },
            cancelSpotOrder: { id: oid },
          }
    case 'kucoin':
      return perp
        ? {
            getTicker: data({ bestBidPrice: '100', bestAskPrice: '101' }),
            getSymbol: data({
              symbol: s,
              tickSize: 0.1,
              lotSize: 1,
              multiplier: 0.01,
              settleCurrency: 'USDT',
            }),
            submitOrder: data({ orderId: oid }),
            getOrderByOrderId: data({
              id: oid,
              clientOid: cid,
              symbol: s,
              dealSize: 1,
              dealValue: '1',
              isActive: true,
            }),
            cancelOrderById: data({ cancelledOrderIds: [oid] }),
          }
        : {
            getTicker: data({ bestBid: '100', bestAsk: '101' }),
            getSymbol: data({
              symbol: s,
              baseIncrement: '0.01',
              priceIncrement: '0.1',
              minFunds: null,
              baseMinSize: '',
              quoteCurrency: 'USDT',
            }),
            submitHFOrder: data({ orderId: oid }),
            getHFOrderDetailsByOrderId: data({
              id: oid,
              clientOid: cid,
              symbol: s,
              dealSize: '1',
              dealFunds: '100',
              active: true,
            }),
            cancelHFOrder: data({ orderId: oid }),
          }
    case 'coinbase':
      return perp
        ? {
            getOrderBook: { best_bid_price: 100, best_ask_price: 101 },
            getInstrument: {
              instrument_name: s,
              future_type: 'linear',
              settlement_currency: 'USDC',
              settlement_period: 'perpetual',
              quote_currency: 'USDC',
              tick_size: 0.1,
              contract_size: 0.01,
            },
            submitSell: { order: { order_id: oid } },
            getOrderState: {
              order_id: oid,
              instrument_name: s,
              label: 'cbnode' + cid,
              filled_amount: 1,
              average_price: 100,
              order_state: 'open',
            },
            cancelOrder: { order_id: oid },
          }
        : {
            getPublicProductBook: { pricebook: { bids: [{ price: '100' }], asks: [{ price: '101' }] } },
            getPublicProduct: {
              product_id: s,
              product_type: 'SPOT',
              quote_currency_id: 'USD',
              price_increment: '0.1',
              base_increment: '0.01',
            },
            submitOrder: { success: true, success_response: { order_id: oid } },
            getOrder: {
              order: {
                product_id: s,
                order_id: oid,
                client_order_id: 'cbnode' + cid,
                filled_size: '1',
                average_filled_price: '100',
                status: 'OPEN',
              },
            },
            cancelOrders: { results: [{ success: true, order_id: oid }] },
          }
    case 'htx':
      return perp
        ? {
            getLinearSwapMarketDepth: { tick: levels },
            getLinearSwapContractInfo: data([
              { contract_code: s, business_type: 'swap', contract_size: 0.01, price_tick: 0.1 },
            ]),
            submitMultiAssetOrder: data({ order_id: oid }),
            getMultiAssetOrderInfo: data({
              contract_code: s,
              order_id: oid,
              client_order_id: cid,
              trade_volume: '1',
              trade_avg_price: '100',
              state: 4,
            }),
            cancelMultiAssetOrder: data({ order_id: oid }),
          }
        : {
            getMarketDepth: { tick: levels },
            getMarketSymbolsSettings: data([{ symbol: s, pp: 1, ap: 2, qc: 'usdt', minov: 1 }]),
            submitOrder: data(oid),
            getOrder: data({
              symbol: s,
              id: 123,
              'client-order-id': getOrderIdPrefix() + cid,
              'field-amount': '1',
              'field-cash-amount': '100',
              state: 'partial-filled',
            }),
            cancelOrderById: data(oid),
          }
    case 'kraken':
      return perp
        ? {
            getOrderbook: {
              orderBook: {
                bids: [['1', '100'], ['99', '5'], ['100', '10']],
                asks: [['101', '8'], ['102', '4']],
              },
            },
            getInstruments: {
              instruments: [
                {
                  symbol: s,
                  type: 'flexible_futures',
                  tickSize: 0.1,
                  contractSize: 1,
                  contractValueTradePrecision: 2,
                },
              ],
            },
            submitOrder: { sendStatus: { status: 'placed', order_id: oid } },
            getOrderStatus: {
              orders: [
                { order: { orderId: oid, cliOrdId: cid, symbol: s, filled: 1 }, status: 'ENTERED_BOOK' },
              ],
            },
            getFills: { fills: [{ order_id: oid, size: 1, price: 100 }] },
            cancelOrder: { cancelStatus: { status: 'cancelled' } },
          }
        : {
            getOrderBook: result({ XXBTZUSD: levels }),
            getAssetPairs: result({
              XXBTZUSD: { altname: s, pair_decimals: 1, lot_decimals: 2, quote: 'ZUSD', ordermin: '0.01' },
            }),
            submitOrder: result({ txid: [oid] }),
            getOrders: result({ [oid]: { cl_ord_id: cid, status: 'open', vol_exec: '1', price: '100' } }),
            cancelOrder: result({ count: 1 }),
          }
    case 'hyperliquid':
      return {
        resolveAsset: { kind: m, canonicalName: s, assetId: perp ? 0 : 10000, szDecimals: 2 },
        getSpotMetadata: { tokens: [{ index: 0, name: 'USDC' }], universe: [{ index: 0, tokens: [1, 0] }] },
        getOrderBook: { levels: [[{ px: '100' }], [{ px: '101' }]] },
        submitLimitOrder: { status: 'ok', response: { data: { statuses: [{ resting: { oid: 123 } }] } } },
        getOrderStatus: {
          status: 'order',
          order: { order: { oid: 123, cloid: wire, origSz: '2', sz: '1' }, status: 'open' },
        },
        getUserFills: [{ oid: 123, px: '100', sz: '1' }],
        cancelOrdersByClientOrderId: { status: 'ok', response: { data: { statuses: ['success'] } } },
      }
  }
}
for (const i of market)
  test(i.exchange + ' ' + i.market + ' SDK market, placement, fill and scoped cancel', async () => {
    const calls = []
    const client = Object.fromEntries(
      Object.entries(responses(i.exchange, i.market, i.symbol)).map(([method, r]) => [
        method,
        async (p) => {
          calls.push({ method, p })
          return r
        },
      ]),
    )
    const a = createAdapters({ env, clients: { [i.exchange]: { [i.market]: client } } })[i.exchange]
    const b = await fetchTopOfBook(i, a)
    assert.equal(b.bid, '100')
    assert.equal(b.ask, '101')
    assert.equal(b.mid, '100.5')
    assert.equal(b.spread, '1')
    if (i.exchange === 'kucoin' && i.market === 'spot') {
      assert.equal(b.rules.minNotional, '0')
      assert.equal(b.rules.minSize, '0')
    }
    assert.ok((await fixtureAdapter().snapshot(i)).rules.multiplier)
    const o = {
      ...i,
      clientId: cid,
      price: '100',
      size: '2',
      postOnly: true,
      side: 'sell',
      multiplier: b.rules.multiplier,
    }
    assert.equal(await a.place(o), oid)
    const payload = JSON.stringify(calls.at(-1).p)
    assert.ok(payload.includes(i.exchange === 'hyperliquid' ? wire : cid))
    assert.match(payload, /poc|postOnly|post_only|limit-maker|"post"/)
    if (i.exchange === 'gateio' && i.market === 'perp') assert.equal(calls.at(-1).p.size, '-2')
    assert.deepEqual(await a.status(o, oid), {
      orderId: oid,
      clientId: cid,
      filled: '1',
      average: '100',
      done: false,
    })
    await a.cancel(o, oid)
    assert.ok(JSON.stringify(calls.at(-1).p).includes(i.exchange === 'hyperliquid' ? wire : oid))
    assert.throws(() => createAdapters({ env: {} })[i.exchange].authorize(i), /Missing/)
  })
test('SDK errors discard request context and response body', async () => {
  const a = createAdapters({
    env: {},
    clients: {
      gateio: {
        spot: {
          getSpotOrderBook() {
            throw new Error('sensitive-context')
          },
        },
      },
    },
  }).gateio
  await assert.rejects(
    a.snapshot(market[0]),
    (err) => !String(err).includes('sensitive-context') && !err.cause,
  )
})
test('real Gate SDK sends decimal-mode header for public futures requests', async (t) => {
  const i = market.find((x) => x.exchange === 'gateio' && x.market === 'perp')
  const replies = responses('gateio', 'perp', i.symbol)
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push({ url, init })
    assert.equal(init.headers['X-Gate-Size-Decimal'], '1')
    return new Response(
      JSON.stringify(url.includes('order_book') ? replies.getFuturesOrderBook : replies.getFuturesContract),
    )
  })
  const b = await createAdapters({ env: {} }).gateio.snapshot(i)
  assert.equal(b.rules.stepSize, '0.1')
  assert.equal(requests.length, 2)
})
test('Coinbase SDK preserves placement identity through native prefix validation', async () => {
  const { CBAdvancedTradeClient, CBAdvancedTradeGlobalClient } = await import('coinbase-api')
  for (const [m, C] of [
    ['spot', CBAdvancedTradeClient],
    ['perp', CBAdvancedTradeGlobalClient],
  ]) {
    const client = new C()
    const i = market.find((x) => x.exchange === 'coinbase' && x.market === m)
    let native
    client.postPrivate = async (_path, { body }) => {
      native = body.client_order_id ?? body.label
      assert.equal(native, 'cbnode' + cid)
      return m === 'spot'
        ? { success: true, success_response: { order_id: oid } }
        : { order: { order_id: oid } }
    }
    const a = createAdapters({ env, clients: { coinbase: { [m]: client } } }).coinbase
    const o = { ...i, clientId: cid, price: '100', size: '2', postOnly: true, side: 'buy' }
    assert.equal(await a.place(o), oid)
    client.getOrder = async () => ({
      order: {
        product_id: i.symbol,
        client_order_id: native,
        order_id: oid,
        filled_size: '0',
        status: 'OPEN',
      },
    })
    client.getOrderState = async () => ({
      instrument_name: i.symbol,
      label: native,
      order_id: oid,
      filled_amount: 0,
      order_state: 'open',
    })
    assert.equal((await a.status(o, oid)).clientId, cid)
  }
})
test('Kraken recovers a closed derivatives order outside the current-status window', async () => {
  const i = market.find((x) => x.exchange === 'kraken' && x.market === 'perp')
  const history = { uid: oid, tradeable: i.symbol, clientId: cid, filled: '1' }
  const client = {
    getOrderStatus: async () => ({ orders: [] }),
    getOrderEvents: async (p) => {
      assert.equal(p.closed, true)
      assert.equal(p.opened, false)
      return { elements: [{ event: { OrderCancelled: { order: history } } }] }
    },
    getFills: async () => ({ fills: [{ order_id: oid, price: '100', size: '1' }] }),
  }
  const a = createAdapters({ env, clients: { kraken: { perp: client } } }).kraken
  const o = { ...i, clientId: cid, size: '2' }
  assert.deepEqual(await a.status(o, oid), {
    orderId: oid,
    clientId: cid,
    filled: '1',
    average: '100',
    done: true,
  })
  await assert.rejects(a.status({ ...o, clientId: 'unrelated' }, oid), /unresolved/)
})
test('a venue rejection cannot become a journaled cancel acknowledgement', async () => {
  const i = market.find((x) => x.exchange === 'kraken' && x.market === 'perp')
  const client = { cancelOrder: async () => ({ cancelStatus: { status: 'notFound' } }) }
  const a = createAdapters({ env, clients: { kraken: { perp: client } } }).kraken
  await assert.rejects(a.cancel({ ...i, clientId: cid }, oid), /cancellation unconfirmed/)
})
