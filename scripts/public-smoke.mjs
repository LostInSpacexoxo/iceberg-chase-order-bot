// Opt in explicitly. The adapter only receives an empty credentials environment.
import { readFileSync } from 'node:fs'
import { createAdapters, fetchTopOfBook } from '../dist/index.js'
const markets = JSON.parse(readFileSync(new URL('../fixtures/market.json', import.meta.url)))
const adapters = createAdapters({ env: {} })
for (const { exchange, market, symbol } of markets) {
  try {
    const snapshot = await fetchTopOfBook({ exchange, market, symbol }, adapters[exchange])
    console.log(JSON.stringify({ exchange, market, symbol, ...snapshot }))
  } catch {
    console.error(`${exchange} ${market} ${symbol}: public market lookup failed`)
    process.exitCode = 1
  }
}
