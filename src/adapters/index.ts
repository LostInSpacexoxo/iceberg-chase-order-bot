import { RestClient as Gate } from 'gateio-api'
import { SpotClient as KuSpot, FuturesClient as KuPerp } from 'kucoin-api'
import { CBAdvancedTradeClient as CbSpot, CBAdvancedTradeGlobalClient as CbPerp } from 'coinbase-api'
import { RestClient as Hyper } from '@siebly/hyperliquid-api'
import { SpotClient as KrSpot, DerivativesClient as KrPerp } from '@siebly/kraken-api'
import { SpotClient as HtSpot, FuturesClient as HtPerp } from '@siebly/htx-api'
import {
  InputError,
  check,
  exchanges,
  type Adapter,
  type Exchange,
  type Instrument,
  type Market,
} from '../model.js'
import { gateio } from './gateio.js'
import { kucoinSpot, kucoinPerp } from './kucoin.js'
import { coinbaseSpot, coinbasePerp } from './coinbase.js'
import { krakenSpot, krakenPerp } from './kraken.js'
import { htxSpot, htxPerp } from './htx.js'
import { hyperliquid } from './hyperliquid.js'
import type { Venue } from './shared.js'

interface Clients {
  gateio: { spot: Gate; perp: Gate }
  kucoin: { spot: KuSpot; perp: KuPerp }
  coinbase: { spot: CbSpot; perp: CbPerp }
  hyperliquid: { spot: Hyper; perp: Hyper }
  kraken: { spot: KrSpot; perp: KrPerp }
  htx: { spot: HtSpot; perp: HtPerp }
}
export type InjectedClients = { [E in Exchange]?: { [M in Market]?: Partial<Clients[E][M]> } }
export interface AdapterOptions {
  clients?: InjectedClients
  env?: NodeJS.ProcessEnv
}

export function createAdapters({ clients = {}, env = process.env }: AdapterOptions = {}): Record<
  Exchange,
  Adapter
> {
  const net = { timeout: 10000 }
  function credentials(
    e: Exchange,
    m: Market,
  ): {
    apiKey?: string
    apiSecret?: string
    apiPassphrase?: string
    accountAddress?: string
    privateKey?: string
  } {
    const prefix = e.toUpperCase() + (e === 'kraken' && m === 'perp' ? '_FUTURES' : '')
    if (e === 'hyperliquid') {
      check(
        env.HYPERLIQUID_PRIVATE_KEY && env.HYPERLIQUID_ACCOUNT_ADDRESS,
        'Missing Hyperliquid signing key or account address',
      )
      return { privateKey: env.HYPERLIQUID_PRIVATE_KEY, accountAddress: env.HYPERLIQUID_ACCOUNT_ADDRESS }
    }
    const apiKey = env[prefix + '_API_KEY'],
      apiSecret = env[prefix + '_API_SECRET']
    check(apiKey && apiSecret, 'Missing exchange API credentials')
    const apiPassphrase = env.KUCOIN_API_PASSPHRASE
    if (e === 'kucoin') check(apiPassphrase, 'Missing KuCoin passphrase')
    if (e === 'htx' && m === 'spot') check(env.HTX_ACCOUNT_ID, 'Missing HTX spot account ID')
    return { apiKey, apiSecret, ...(e === 'kucoin' && { apiPassphrase }) }
  }
  function lazy<E extends Exchange, M extends Market>(
    e: E,
    m: M,
    make: (opts: ReturnType<typeof credentials> | {}) => Clients[E][M],
  ) {
    const cache = new Map<boolean, Clients[E][M]>()
    return (auth = false) => {
      const opts = auth ? credentials(e, m) : {}
      const injected = clients[e]?.[m]
      if (injected) return injected as Clients[E][M]
      if (!cache.has(auth)) cache.set(auth, make(opts))
      return cache.get(auth)!
    }
  }
  const venues: Record<Exchange, Record<Market, Venue>> = {
    gateio: {
      spot: gateio(
        lazy('gateio', 'spot', (o) => new Gate(o, net)),
        false,
      ),
      perp: gateio(
        lazy(
          'gateio',
          'perp',
          (o) =>
            new Gate(
              {
                ...o,
                customFetchFn: (url, init) =>
                  fetch(url, { ...init, headers: { ...init.headers, 'X-Gate-Size-Decimal': '1' } }),
              },
              net,
            ),
        ),
        true,
      ),
    },
    kucoin: {
      spot: kucoinSpot(lazy('kucoin', 'spot', (o) => new KuSpot(o, net))),
      perp: kucoinPerp(lazy('kucoin', 'perp', (o) => new KuPerp(o, net))),
    },
    coinbase: {
      spot: coinbaseSpot(lazy('coinbase', 'spot', (o) => new CbSpot(o, net))),
      perp: coinbasePerp(lazy('coinbase', 'perp', (o) => new CbPerp(o, net))),
    },
    kraken: {
      spot: krakenSpot(lazy('kraken', 'spot', (o) => new KrSpot(o, net))),
      perp: krakenPerp(lazy('kraken', 'perp', (o) => new KrPerp(o, net))),
    },
    htx: {
      spot: htxSpot(
        lazy('htx', 'spot', (o) => new HtSpot(o, net)),
        env,
      ),
      perp: htxPerp(lazy('htx', 'perp', (o) => new HtPerp(o, net))),
    },
    hyperliquid: {
      spot: hyperliquid(
        lazy('hyperliquid', 'spot', (o) => new Hyper(o, net)),
        false,
      ),
      perp: hyperliquid(
        lazy('hyperliquid', 'perp', (o) => new Hyper(o, net)),
        true,
      ),
    },
  }
  function wrap(e: Exchange): Adapter {
    function venue(i: Instrument) {
      check(e === i.exchange && (i.market === 'spot' || i.market === 'perp'), 'Adapter instrument mismatch')
      return venues[e][i.market]
    }
    async function call<T>(action: string, fn: () => Promise<T>) {
      try {
        return await fn()
      } catch (error) {
        if (error instanceof InputError) throw error
        // SDK errors can include the entire signed request. Never propagate their text or cause.
        throw new InputError(e + ' ' + action + ' unsuccessful; verify venue state before retrying')
      }
    }
    return {
      authorize(i) {
        venue(i)
        credentials(e, i.market)
      },
      snapshot: (i) => call('public snapshot', () => venue(i).snapshot(i)),
      place: (o) => call('place', () => venue(o).place(o)),
      status: (o, id) => call('status', () => venue(o).status(o, id)),
      cancel: (o, id) => call('cancel', () => venue(o).cancel(o, id)),
    }
  }
  return Object.fromEntries(exchanges.map((e) => [e, wrap(e)])) as Record<Exchange, Adapter>
}
export function fetchTopOfBook(i: Instrument, adapter: Adapter = createAdapters()[i.exchange]) {
  return adapter.snapshot(i)
}
