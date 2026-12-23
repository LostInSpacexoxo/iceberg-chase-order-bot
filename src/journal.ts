import {
  closeSync,
  existsSync,
  fsyncSync,
  ftruncateSync,
  linkSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { dirname, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { hostname } from 'node:os'
import { D, check, InputError, type Order, type Receipt } from './model.js'
import type { Config, Plan } from './planner.js'

export type Entry =
  | { type: 'config'; config: Config; plan: Plan; live: boolean }
  | { type: 'stop'; reason: string }
  | {
      type: 'decision'
      decision: string
      price: string
      bound: string
      exposure?: { clip: string; clipCap: string; total: string; totalCap: string; withinCaps: boolean }
    }
  | { type: 'intent'; order: Order; clip: number }
  | { type: 'ack'; clientId: string; orderId: string }
  | { type: 'progress'; receipt: Receipt }
  | { type: 'cancel-intent'; clientId: string; orderId: string; reason: string }
  | { type: 'cancel-receipt'; clientId: string; orderId: string }
  | { type: 'summary'; reason: string; terminal: boolean; filled: string; remaining: string }
export type JournalRecord = Entry & { runId: string; time: number }
export interface Active {
  order: Order
  orderId?: string
  filled: string
  average: string
  cancelReason?: string
}
export interface State {
  runId: string
  config: Config
  plan: Plan
  live: boolean
  started: number
  clip: number
  clipFilled: string
  filled: string
  value: string
  remaining: string
  average: string
  repegs: number
  open: Active | null
  reason: string
  terminal: boolean
  stopping?: string
}
export function replay(records: JournalRecord[]) {
  const states = new Map<string, State>()
  for (const e of records) {
    if (e.type === 'config') {
      check(!states.has(e.runId), 'Duplicate journal configuration')
      states.set(e.runId, {
        runId: e.runId,
        config: e.config,
        plan: e.plan,
        live: e.live,
        started: e.time,
        clip: 0,
        clipFilled: '0',
        filled: '0',
        remaining: e.plan.totalSize,
        value: '0',
        average: '0',
        repegs: 0,
        open: null,
        reason: 'running',
        terminal: false,
      })
    } else {
      const s = states.get(e.runId)
      check(s && !s.terminal, 'Unexpected journal record')
      apply(s, e)
    }
  }
  return states
}
type Update = Exclude<Entry, { type: 'config' }>
export function apply(s: State, e: Update) {
  const a = s.open
  switch (e.type) {
    case 'stop':
      s.stopping = e.reason
      break
    case 'decision':
      s.reason = 'running'
      break
    case 'intent':
      check(
        !a && e.clip === s.clip && e.order.clientId.startsWith(s.config.clientIdPrefix ?? 'icb-'),
        'Unexpected clip intent',
      )
      check(
        e.order.exchange === s.config.exchange &&
          e.order.market === s.config.market &&
          e.order.symbol === s.config.symbol &&
          e.order.side === s.config.side,
        'Journal instrument mismatch',
      )
      s.open = { order: e.order, filled: '0', average: '0' }
      break
    case 'ack':
      check(
        a && a.order.clientId === e.clientId && (!a.orderId || a.orderId === e.orderId),
        'Unexpected acknowledgement',
      )
      a.orderId = e.orderId
      break
    case 'progress': {
      const r = e.receipt
      check(a && a.order.clientId === r.clientId && a.orderId === r.orderId, 'Unexpected fill receipt')
      const q = new D(r.filled),
        delta = q.minus(a.filled),
        m = a.order.multiplier
      check(delta.gte(0) && q.lte(a.order.size), 'Non-monotonic cumulative fill')
      const value = q.mul(r.average).minus(new D(a.filled).mul(a.average)).mul(m)
      check(value.gte(0) && (q.eq(0) || new D(r.average).gt(0)), 'Invalid cumulative fill value')
      s.value = new D(s.value).plus(value).toFixed()
      s.filled = new D(s.filled).plus(delta).toFixed()
      s.clipFilled = new D(s.clipFilled).plus(delta).toFixed()
      s.remaining = new D(s.plan.totalSize).minus(s.filled).toFixed()
      check(
        new D(s.remaining).gte(0) && new D(s.clipFilled).lte(s.plan.clips[s.clip]),
        'Fill exceeds schedule',
      )
      s.average = new D(s.filled).gt(0) ? new D(s.value).div(new D(s.filled).mul(m)).toFixed() : '0'
      a.filled = r.filled
      a.average = r.average
      if (r.done) {
        s.open = null
        if (new D(s.clipFilled).eq(s.plan.clips[s.clip])) {
          s.clip++
          s.clipFilled = '0'
        }
      }
      break
    }
    case 'cancel-intent':
      check(a && a.order.clientId === e.clientId && a.orderId === e.orderId, 'Unexpected cancel intent')
      if (!a.cancelReason && e.reason === 'repeg') s.repegs++
      a.cancelReason = e.reason
      if (e.reason !== 'repeg') s.stopping = e.reason
      break
    case 'cancel-receipt':
      check(
        a?.orderId === e.orderId && a.order.clientId === e.clientId && a.cancelReason,
        'Unexpected cancel receipt',
      )
      break
    case 'summary':
      check(!e.terminal || !a, 'Terminal run has an unresolved order')
      s.reason = e.reason
      s.terminal = e.terminal
      break
    default:
      throw new InputError('Unrecognized journal record')
  }
}
function code(e: unknown) {
  return (e as NodeJS.ErrnoException)?.code
}
function synced(path: string, flags: string, fn: (fd: number) => void) {
  const fd = openSync(path, flags, 0o600)
  try {
    fn(fd)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}
function ownerDead(path: string) {
  let raw: string
  try {
    raw = readFileSync(path, 'utf8')
  } catch (e) {
    if (code(e) === 'ENOENT') throw new InputError('Journal busy')
    throw e
  }
  const owner = JSON.parse(raw)
  check(
    owner.host === hostname() && Number.isSafeInteger(owner.pid) && owner.pid > 0,
    'Cannot verify journal lock owner',
  )
  try {
    process.kill(owner.pid, 0)
    return false
  } catch (e) {
    return code(e) === 'ESRCH'
  }
}
export class IcebergJournal {
  readonly path: string
  constructor(path = './iceberg-journal.jsonl') {
    this.path = resolve(path)
  }

  private read(repair: boolean): JournalRecord[] {
    let buf: Buffer
    try {
      buf = readFileSync(this.path)
    } catch (e) {
      if (code(e) === 'ENOENT') return []
      throw e
    }
    const end = buf.lastIndexOf(10) + 1
    if (repair && end < buf.length) synced(this.path, 'r+', (fd) => ftruncateSync(fd, end))
    return buf
      .subarray(0, end)
      .toString('utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
  }
  status(runId?: string) {
    const states = [...replay(this.read(false)).values()]
    return states.filter((s) => runId === undefined || s.runId === runId)
  }
  private acquire() {
    const lock = this.path + '.lock',
      staged = lock + '.' + randomUUID()
    // Publish a fully initialized owner atomically. A crash before link leaves only an inert staging file.
    synced(staged, 'wx', (fd) => writeFileSync(fd, JSON.stringify({ host: hostname(), pid: process.pid })))
    function publish(target: string) {
      try {
        linkSync(staged, target)
        return
      } catch (e) {
        if (code(e) !== 'EEXIST') throw e
      }
      check(ownerDead(target), 'Journal busy')
      // Reapers are writers too. Re-read the owner under the guard, which is itself recoverable.
      const guard = target + '.reap'
      publish(guard)
      try {
        if (existsSync(target)) {
          check(ownerDead(target), 'Journal busy')
          unlinkSync(target)
        }
        linkSync(staged, target)
      } finally {
        unlinkSync(guard)
      }
    }
    try {
      publish(lock)
    } finally {
      unlinkSync(staged)
    }
    return () => unlinkSync(lock)
  }
  async transaction<T>(
    fn: (states: Map<string, State>, append: (r: JournalRecord) => void) => Promise<T>,
    waitMs = 0,
  ): Promise<T> {
    const until = Date.now() + waitMs
    let release
    for (;;) {
      try {
        release = this.acquire()
        break
      } catch (e) {
        const busy = (e instanceof InputError && e.message === 'Journal busy') || code(e) === 'EEXIST'
        if (!busy || Date.now() >= until) throw e
        await sleep(50)
      }
    }
    try {
      const states = replay(this.read(true))
      const fresh = !existsSync(this.path)
      const fd = openSync(this.path, 'a', 0o600)
      try {
        if (fresh) synced(dirname(this.path), 'r', () => {})
        return await fn(states, (r) => {
          writeFileSync(fd, JSON.stringify(r) + '\n')
          fsyncSync(fd)
        })
      } finally {
        closeSync(fd)
      }
    } finally {
      release()
    }
  }
}
