# iceberg-chase-order-bot

## Install from GitHub

Use Node.js 20 or later. GitHub installation is available while npm publishing is rate-limited.

```sh
git clone https://github.com/LostInSpacexoxo/iceberg-chase-order-bot.git
cd iceberg-chase-order-bot
npm install
node dist/cli.js --help
```

To install the CLI and typed ESM library in another project, run

```sh
npm install git+https://github.com/LostInSpacexoxo/iceberg-chase-order-bot.git
npx iceberg-chase-order-bot --help
```

Version 0.1.0 executes an iceberg as a sequence of visible limit orders. Each clip follows the book within a price bound set at the start of the run. The default mode uses public data, simulates fills and journals each decision. The library uses the Siebly SDKs because their request signing, typed models and consistent exchange wrappers make the exchange APIs easy to use.

## Try it offline

From the clone, run these Bash commands. The temporary directory gives the example a fresh journal. The fixture contains one spot and one perpetual market per exchange.

```bash
journal="$(mktemp -d)/journal.jsonl"
io=(--fixture fixtures/market.json --journal "$journal" --run-id demo)
order=(--exchange gateio --market spot --symbol BTC_USDT --side buy
       --total-size 0.002 --clip-size 0.001 --post-only --poll-interval-ms 0)
```

**Plan two visible clips**

```bash
node dist/cli.js plan "${io[@]}" "${order[@]}"
```

```text
gateio spot BTC_USDT · buy · bid 64000 · ask 64001
peg 64000 · bound 64320 · clip cap 250 · total cap 1000
clip  size  price
1  0.001  64000
2  0.001  64000
```

**Simulate two polls**. The second poll fills half the first clip. Simulated fills use the limit price and the lot increment. They demonstrate reconciliation and do not estimate queue position or fill probability.

```bash
node dist/cli.js run "${io[@]}" "${order[@]}" --max-cycles 2
```

```text
Run demo (dry) · planned clips 0.001, 0.001 · bound 64320
lot, minimum and price checks passed · peg 64000 · bound 64320 · clip 64/250 · total 128/1000 · caps pass
clip 1 · buy 0.001 @ 64000 · icb-o2KndSyUnvGpS34M_oMaaA
ack sim-icb-o2KndSyUnvGpS34M_oMaaA
progress sim-icb-o2KndSyUnvGpS34M_oMaaA · filled 0.0005 @ 64000
hold · peg 64000 · bound 64320
cycle limit · filled 0.0005 · remaining 0.0015
```

**Preview cancellation**. The ID comes from the journal. Client IDs vary between runs.

```bash
node dist/cli.js cancel "${io[@]}"
```

```text
Preview demo  open=icb-o2KndSyUnvGpS34M_oMaaA  remaining=0.0015
```

**Inspect the partial fill**

```bash
node dist/cli.js status "${io[@]}"
```

```text
demo  dry  BTC_USDT  cycle limit  filled=0.0005  remaining=0.0015  avg=64000  repegs=0  open=icb-o2KndSyUnvGpS34M_oMaaA
```

Resume this simulation with `node dist/cli.js run "${io[@]}"`. The journal supplies the original configuration. Omit `--run-id` from `status` to see every run. Use `--format json` for machine-readable output. A run emits one JSON object per event and a final state object.

## Use public market data

Omit the fixture to read a real order book and instrument rules. Both commands below are keyless. The second simulates trading against successive public snapshots.

```sh
node dist/cli.js plan --exchange kucoin --market spot --symbol BTC-USDT \
  --side buy --total-notional 120 --clip-notional 40 --format json

node dist/cli.js run --exchange gateio --market perp --symbol BTC_USDT \
  --side sell --total-size 3 --clip-size 1 --peg passive --offset-ticks 2 \
  --post-only --max-chase-bps 30 --max-cycles 3
```

### Exchanges

Symbols are venue-native and case-sensitive. Credentials are environment variables used only for live execution and live cancellation.

| Exchange | Spot / linear perp example | Live environment | Pinned Siebly SDK |
| --- | --- | --- | --- |
| Gate | `BTC_USDT` / `BTC_USDT` (USDT) | `GATEIO_API_KEY`, `GATEIO_API_SECRET` | [gateio-api 1.8.0](https://www.npmjs.com/package/gateio-api/v/1.8.0) · [GitHub](https://github.com/sieblyio/gateio-api) |
| KuCoin | `BTC-USDT` / `XBTUSDTM` (USDT) | `KUCOIN_API_KEY`, `KUCOIN_API_SECRET`, `KUCOIN_API_PASSPHRASE` | [kucoin-api 2.8.0](https://www.npmjs.com/package/kucoin-api/v/2.8.0) · [GitHub](https://github.com/sieblyio/kucoin-api) |
| Coinbase | `BTC-USD` / `BTC_USDC-PERPETUAL` (Advanced Trade Global, USDC) | `COINBASE_API_KEY`, `COINBASE_API_SECRET` | [coinbase-api 1.5.0](https://www.npmjs.com/package/coinbase-api/v/1.5.0) · [GitHub](https://github.com/sieblyio/coinbase-api) |
| Hyperliquid | `PURR/USDC` / `BTC` (USDC) | `HYPERLIQUID_PRIVATE_KEY`, `HYPERLIQUID_ACCOUNT_ADDRESS` (trading account for status and fills) | [@siebly/hyperliquid-api 1.1.0](https://www.npmjs.com/package/@siebly/hyperliquid-api/v/1.1.0) · [GitHub](https://github.com/sieblyio/hyperliquid-api) |
| Kraken | `XBTUSD` / `PF_XBTUSD` (USD) | Spot uses `KRAKEN_API_KEY`, `KRAKEN_API_SECRET`. Derivatives use `KRAKEN_FUTURES_API_KEY`, `KRAKEN_FUTURES_API_SECRET`. | [@siebly/kraken-api 1.3.0](https://www.npmjs.com/package/@siebly/kraken-api/v/1.3.0) · [GitHub](https://github.com/sieblyio/kraken-api) |
| HTX | `btcusdt` / `BTC-USDT` (USDT) | `HTX_API_KEY`, `HTX_API_SECRET`, plus `HTX_ACCOUNT_ID` for spot. Perps use V5 cross margin and one-way position mode. | [@siebly/htx-api 1.2.0](https://www.npmjs.com/package/@siebly/htx-api/v/1.2.0) · [GitHub](https://github.com/sieblyio/htx-api) |

## Sizing, pricing and bounds

- Supply exactly one total and one clip size, each in quantity or quote notional. Notional is limit price × native order quantity × multiplier. Gate, KuCoin and HTX perp clips use contracts. KuCoin perpetual orders request 1× leverage. Coinbase Global accepts underlying asset amounts. For USD caps, USD, USDT and USDC quote units each count as one dollar. Caps exclude fees and funding.
- The initial rounded peg converts notional targets to quantities. Quantities floor to whole lot increments. The planner checks minimum size and quote value for every clip and reserves a tradable final clip when possible. A target smaller than one lot or an infeasible schedule produces an error. `--clip-variance-pct` varies the nominal quantity by a seeded percentage before rounding. Set `--seed` to reproduce a schedule.
- `--peg best` joins the bid for a buy and the ask for a sell. `mid` starts at the midpoint. `passive` defaults to one tick behind the best quote. `--offset-ticks` or `--offset-bps` moves the chosen peg toward a lower buy or higher sell price. Buy prices round down and sell prices round up. `--post-only` checks the opposite quote and sends the venue's maker-only instruction.
- The initial peg anchors the default 50 bps chase bound. A buy ceiling is the lower of the chase bound and `--limit-price`. A sell floor is the higher. An out-of-bound quote stops the run and triggers reconciliation and cancellation of any active order.
- Set one of `--repeg-ticks` and `--repeg-bps` for hysteresis. With neither supplied, a move of one tick or 5 bps qualifies. Default polling is 2,000 ms, with 20 re-pegs and 300 seconds per run. Each replacement uses a fresh book and the unfilled portion of that clip.
- Gate requests decimal contract sizes and Hyperliquid derives the tick at each candidate price. Hyperliquid’s minimum order value is 10 quote units. [Gate futures rules](https://www.gate.com/docs/developers/apiv4/en/futures/) · [Hyperliquid order validation](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/error-responses)

## Live execution and recovery

Real orders require both `--live --confirm` and the selected venue's credentials. Set explicit `--allow-exchanges` and `--allow-symbols` as comma-separated exact matches to restrict a run. With no allowlist supplied, the selected instrument is eligible. Before placement the engine checks the entire schedule, then checks each submitted limit price and remaining projected notional. Defaults are 250 per clip, 1,000 per run and one open bot order per exchange in the journal. Each individual run maintains a single active clip. Sell fills can receive price improvement above their submitted limit value.

Keep the journal on a local filesystem supporting exclusive create, hard links and fsync. Use the same journal for processes sharing an account. The default is `./iceberg-journal.jsonl`. A local PID lock serializes side effects and releases between polls. The writer flushes each intent before placement or cancellation. Replay discards a torn final line, retains unresolved intents and uses cumulative fills to avoid double counting.

A dry cycle limit leaves the simulated clip available for inspection and resume. A live cycle or duration limit cancels the active order and reconciles its final fill. An interruption can leave an outstanding exchange order. Restart with the same journal, mode, account and run ID. Use `cancel --journal FILE --run-id ID` to preview, or add `--live --confirm` to cancel the journaled live order. The bot checks the returned client ID before canceling and waits for terminal status before replacing. It preserves unresolved state when an acknowledgement, matching order or complete fill history is unavailable. Reconcile such a run at the venue before starting another journal.

The default client ID prefix is `icb-`. Set `--client-id-prefix` to 1–8 ASCII letters, digits, hyphens or underscores. Gate, Coinbase and HTX spot add their native or SDK prefix. Hyperliquid encodes the run's unique ID as a 128-bit hexadecimal client order ID. The journal retains the logical client ID and venue order ID. SDK request errors are reduced to operation-level messages.

## Library

```js
import {
  createAdapters, fetchTopOfBook, fixtureAdapter, planIceberg,
  runIceberg, cancelRunOrders, IcebergJournal
} from 'iceberg-chase-order-bot'

const config = {
  exchange: 'gateio', market: 'spot', symbol: 'BTC_USDT', side: 'buy',
  totalSize: '0.002', clipSize: '0.001', postOnly: true
}
const adapter = fixtureAdapter()
const book = await fetchTopOfBook(config, adapter)
const plan = planIceberg(config, book)
const journal = new IcebergJournal('./example.jsonl')
const run = await runIceberg(config, { adapter, journal, runId: 'example', maxCycles: 1 })
const preview = await cancelRunOrders(run.runId, { journal })

// Keyless SDK adapters, with separate lazy clients for signed requests.
const publicAdapters = createAdapters({ env: {} })
```

`exchanges` lists the six supported names. `computePegPrice(config, book)` returns a decimal string. `createAdapters({ clients, env })` accepts SDK-shaped clients keyed by exchange and market, such as `clients.kucoin.spot`. Pass decimal strings for prices, sizes and basis points. `journal.status(runId)` returns the persisted schedule, open order, cumulative fills and weighted average fill price.

## Verification

```sh
npm run typecheck
npm run build
npm test
npm run verify:package
```

The test suite blocks network connections, including in spawned CLI processes. Package verification installs both the packed tarball and the current Git commit into temporary consumer projects. For an explicit public-network smoke check, run `npm run test:live`. It reads books and rules for all twelve fixture symbols using an empty credential environment.

[MIT license](LICENSE)
