import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

test('CLI plan, bounded run, preview, offline status and resume', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'iceberg-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const cli = (...args) => spawnSync(process.execPath, ['dist/cli.js', ...args], { encoding: 'utf8' })
  const json = (...args) => {
    const p = cli(...args, '--format', 'json')
    assert.equal(p.status, 0, p.stderr)
    return JSON.parse(p.stdout.trim().split('\n').at(-1))
  }
  const opts = [
    '--fixture',
    'fixtures/market.json',
    '--journal',
    join(dir, 'journal'),
    '--run-id',
    'offline',
  ]
  const order = [
    '--exchange',
    'gateio',
    '--market',
    'spot',
    '--symbol',
    'BTC_USDT',
    '--side',
    'buy',
    '--total-size',
    '0.002',
    '--clip-size',
    '0.001',
    '--poll-interval-ms',
    '0',
  ]
  assert.match(cli('--help').stdout, /dry-run/)
  assert.equal(json('plan', ...opts, ...order).anchor, '64000')
  assert.equal(json('run', ...opts, ...order, '--max-cycles', '1').open.order.size, '0.001')
  assert.equal(json('cancel', ...opts).preview, true)
  assert.equal(json('status', ...opts)[0].filled, '0')
  assert.equal(json('run', ...opts).remaining, '0')
  assert.equal(cli('run', ...opts, ...order, '--live', '--confirm').status, 1)
  assert.equal(cli('plan', '--bad-option').status, 1)
})
