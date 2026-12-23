import type { SpotClient,DerivativesClient } from '@siebly/kraken-api'
import { book, check, dec, rules, safeNumber, unit } from '../model.js'
import { id, receipt, terminal, fillAverage, type Client, type Venue } from './shared.js'

export function krakenSpot(client: Client<SpotClient>): Venue {
  return {
    async snapshot({symbol:pair}) {
      const [{result:books},{result:pairs}] = await Promise.all([client().getOrderBook({pair,count:1}),client().getAssetPairs({pair})])
      const entry = Object.entries(pairs).find(([key,p]) => [key,p.altname,p.wsname].includes(pair))
      check(entry,'Kraken asset pair unavailable')
      const [key,r] = entry, b = books[key]
      return book(b.bids[0]?.[0],b.asks[0]?.[0],rules(r.tick_size ?? unit(r.pair_decimals),unit(r.lot_decimals),1,r.ordermin,r.costmin,r.quote === 'ZUSD' ? 'USD' : r.quote))
    },
    async place(o) {
      return id((await client(true).submitOrder({pair:o.symbol,type:o.side,ordertype:'limit',volume:o.size,price:o.price,
        cl_ord_id:o.clientId,...(o.postOnly && {oflags:'post'})})).result.txid?.[0])
    },
    async status(o,oid) {
      let result
      if (oid) result = (await client(true).getOrders({txid:oid})).result
      else {
        const query = {cl_ord_id:o.clientId}
        const open = (await client(true).getOpenOrders(query)).result.open
        result = Object.keys(open).length ? open : (await client(true).getClosedOrders(query)).result.closed
      }
      const found = Object.entries(result).find(([k,r]) => (!oid || oid === k) && r.cl_ord_id === o.clientId)
      check(found,'Kraken order unresolved')
      const [key,r] = found
      return receipt(o,key,r.cl_ord_id,r.vol_exec,r.price,terminal(r.status,['pending','open'],['closed','canceled','expired']))
    },
    async cancel(_o,txid) { await client(true).cancelOrder({txid}) }
  }
}
export function krakenPerp(client: Client<DerivativesClient>): Venue {
  return {
    async snapshot({symbol}) {
      const [{orderBook:b},{instruments}] = await Promise.all([client().getOrderbook({symbol}),client().getInstruments()])
      const r = instruments.find(x => x.symbol === symbol)
      check(r && /^PF_.*USD$/i.test(symbol) && r.type !== 'futures_inverse','Expected Kraken USD linear perpetual')
      return book(b.bids[0]?.[0],b.asks[0]?.[0],rules(r.tickSize,unit(r.contractValueTradePrecision ?? 0),r.contractSize,0,0,'USD'))
    },
    async place(o) {
      const {sendStatus:r} = await client(true).submitOrder({symbol:o.symbol,side:o.side,orderType:o.postOnly ? 'post' : 'lmt',
        size:safeNumber(o.size),limitPrice:safeNumber(o.price),cliOrdId:o.clientId})
      check(['placed','filled','partiallyFilled'].includes(r.status),'Kraken order rejected')
      return id(r.order_id)
    },
    async status(o,oid) {
      const {orders} = await client(true).getOrderStatus(oid ? {orderIds:[oid]} : {cliOrdIds:[o.clientId]})
      const item = orders.find(x => x.order.cliOrdId === o.clientId && x.order.symbol === o.symbol)
      check(item,'Kraken derivatives status unavailable')
      const r = item.order, q = dec(r.filled).toFixed()
      const fills = q === '0' ? [] : (await client(true).getFills()).fills.filter(x => x.order_id === r.orderId)
      return receipt(o,r.orderId,r.cliOrdId,q,fillAverage(fills,q),terminal(item.status,['ENTERED_BOOK'],['FULLY_EXECUTED','CANCELLED','REJECTED']))
    },
    async cancel(_o,order_id) { await client(true).cancelOrder({order_id}) }
  }
}
