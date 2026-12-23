import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

const root = fileURLToPath(new URL('../', import.meta.url))
const temp = mkdtempSync(join(tmpdir(), 'iceberg-package-'))
const name = 'iceberg-chase-order-bot'
function run(command, args, cwd, extra = {}) {
  return execFileSync(command, args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ...extra },
    stdio: ['ignore', 'pipe', 'inherit'],
  }).trim()
}
try {
  const packed = JSON.parse(run('npm', ['pack', '--json', '--pack-destination', temp], root))
  const sha = run('git', ['rev-parse', 'HEAD'], root)
  const sources = {
    tarball: join(temp, packed[0].filename),
    git: 'git+' + pathToFileURL(root).href + '#' + sha,
  }
  for (const [kind, source] of Object.entries(sources)) {
    const dir = join(temp, kind)
    mkdirSync(dir)
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ name: 'fixture-consumer', version: '1.0.0', private: true, type: 'module' }),
    )
    run('npm', ['install', '--no-audit', '--no-fund', source], dir)
    const cli = join(dir, 'node_modules', '.bin', name)
    const offline = { NODE_OPTIONS: '--import ' + JSON.stringify(join(root, 'test', 'block-network.mjs')) }
    assert.match(run(cli, ['--help'], dir, offline), /dry-run/)
    const args = [
      '--fixture',
      join(dir, 'node_modules', name, 'fixtures', 'market.json'),
      '--exchange',
      'gateio',
      '--market',
      'spot',
      '--symbol',
      'BTC_USDT',
      '--side',
      'buy',
      '--total-size',
      '0.001',
      '--clip-size',
      '0.001',
      '--poll-interval-ms',
      '0',
      '--format',
      'json',
    ]
    assert.equal(JSON.parse(run(cli, ['plan', ...args], dir, offline)).anchor, '64000')
    const result = run(cli, ['run', ...args, '--max-cycles', '4'], dir, offline)
    assert.equal(JSON.parse(result.split('\n').at(-1)).reason, 'filled')
    run(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import * as api from '${name}';
      import assert from 'node:assert/strict';
      assert.equal(api.exchanges.length,6);
      for(const k of ['createAdapters','fixtureAdapter','fetchTopOfBook','planIceberg','computePegPrice','runIceberg','cancelRunOrders','IcebergJournal']) assert.equal(typeof api[k],'function');`,
      ],
      dir,
      offline,
    )
    console.log(kind + ' install passed · CLI help, fixture plan/run, ESM exports')
  }
} finally {
  rmSync(temp, { recursive: true, force: true })
}
