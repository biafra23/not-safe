import { ClosedError, StuckError } from './errors'
import { REVERTED } from './reader'
import { formatBlock, formatBlockTime, formatEstimatedTime } from './format'

/**
 * What is read from Swarm and computed, in the browser's console: for whoever opens the app with `?debug=1`. It is sent
 * nowhere, and nothing here runs otherwise.
 */

/** What the worker tells (public/ethswarm/src/debug.mjs) */
type Line =
  | {
      t: 'read'
      source: string
      kind: string
      address: string
      at: number
      ms: number
      bytes: number | null
      error?: string
    }
  | { t: 'retry'; source: string; address: string; error: string }
  | { t: 'wasm'; call: string; ms: number; error?: string }
  | { t: 'calls'; calls: Record<string, [count: number, ms: number]> }

type Read = Extract<Line, { t: 'read' }>
type Totals = { reads: number; missing: number; failed: number; bytes: number; ms: number }
type Problem = { name?: string; code?: number; message?: string } | string
type Answer = { error?: Problem | null; atBase?: Problem | null }
type Level = 'debug' | 'info' | 'warn'

const KEY = 'swarmDebug'
/** Of the lines that can be copied */
export const _MAX_LINES = 5_000
/** Without a read for this long, a page has loaded, in ms */
export const _SUMMARY_AFTER = 5_000
/** Of the lines for groups of reads, in ms: the worker tells of its reads far more often */
export const _GROUP_TIME = 1_000
/** Single reads are for the console's level "Verbose". Those that took longer than this are worth more, in ms */
const SLOW_READ = 10_000

const readSwitch = (): boolean => {
  if (typeof window === 'undefined') return false
  const asked = new URLSearchParams(location.search).get('debug')
  try {
    if (asked === '1') sessionStorage.setItem(KEY, '1')
    if (asked === '0') sessionStorage.removeItem(KEY)
    return sessionStorage.getItem(KEY) === '1'
  } catch {
    // Without a storage it holds for this page
    return asked === '1'
  }
}

// When the app starts: soon after, the router may have gone to a page whose URL does not have it
const isOn = readSwitch()

/** `?debug=1` holds for the tab, until `?debug=0` */
export const isDebug = (): boolean => isOn

const lines: string[] = []

const log = (level: Level, text: string) => {
  lines.push(`${new Date().toISOString()} ${level} ${text}`)
  // Not one by one: that moves all others each time
  if (lines.length > 1.2 * _MAX_LINES) lines.splice(0, lines.length - _MAX_LINES)
  console[level](`[swarm] ${text}`)
}

export const getDebugLog = (): string => lines.slice(-_MAX_LINES).join('\n')

const formatMs = (ms: number) => (ms < 9_950 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`)
const formatBytes = (bytes: number) => (bytes < 100_000 ? `${bytes} bytes` : `${(bytes / 1e6).toFixed(1)} MB`)

const createTotals = (): Totals => ({ reads: 0, missing: 0, failed: 0, bytes: 0, ms: 0 })

const count = (totals: Totals, { bytes, error }: Read) => {
  totals.reads++
  totals.bytes += bytes ?? 0
  if (error !== undefined) totals.failed++
  else if (bytes === null) totals.missing++
}

const formatTotals = ({ reads, missing, failed, bytes }: Totals) =>
  [
    `${reads} reads`,
    formatBytes(bytes),
    ...(missing ? [`${missing} not there`] : []),
    ...(failed ? [`${failed} failed`] : []),
  ].join(', ')

/** Since the page was loaded, by the name of the source */
const totals = new Map<string, Totals>()
/** What was not read again since then */
let cached = 0

/** The first parameter is an address, a hash or a block. Of others it can be what is signed, or a signed transaction */
const HAS_PUBLIC_PARAM =
  /^eth_get(Balance|Code|StorageAt|TransactionCount|TransactionByHash|TransactionReceipt|BlockByHash)$/

const isText = (part: unknown): part is string => typeof part === 'string' && part !== ''

/** Centuries away */
const MAX_BLOCK = 1e9

const formatBlockParam = (param: unknown) => {
  const isBlock =
    (Number.isSafeInteger(param) && Number(param) >= 0) ||
    (typeof param === 'string' && /^0x[\da-f]{1,13}$/i.test(param))
  if (isBlock) {
    const block = Number(param)
    // Any number can be asked for, but no time is known for one that far away
    return `block ${formatBlock(block)}${block < MAX_BLOCK ? ` (${formatEstimatedTime(block)})` : ''}`
  }
  // Such as "latest". Nothing else is shown
  return typeof param === 'string' && /^[a-z]{1,10}$/.test(param) ? param : undefined
}

const formatProblem = (problem?: Problem | null): string =>
  typeof problem === 'string' ? problem : [problem?.name, problem?.message].filter(Boolean).join(': ')

const formatFilter = (filter?: { address?: unknown; fromBlock?: unknown; toBlock?: unknown }): unknown[] => {
  const { address, fromBlock, toBlock } = filter ?? {}
  const from = formatBlockParam(fromBlock)
  const to = formatBlockParam(toBlock)
  return [...[address].flat(), isText(from) && `from ${from}`, isText(to) && `to ${to}`]
}

/** A block that the history of the newest blocks goes on from, or that of an entry in its index */
const formatPlace = (label: string, place: unknown) => {
  const block = formatBlockParam((place as { block?: unknown } | null | undefined)?.block)
  return block && `${label} ${block}`
}

/**
 * What of a call's arguments is shown. Never the data of an `eth_call`, which can hold signatures: only the contract and
 * the method's selector.
 */
const formatArgs = (args: Record<string, unknown>): string => {
  const { method, params, to, data, address, contract, number, hash, name, above, from, entry } = args
  const [call] = Array.isArray(params) ? params : []
  const parts = [
    method,
    ...(method === 'eth_getBlockByNumber' ? [formatBlockParam(call)] : []),
    ...(typeof call === 'string'
      ? [HAS_PUBLIC_PARAM.test(String(method)) && call]
      : [call?.to ?? to, (call?.data ?? data)?.slice?.(0, 10)]),
    ...(method === 'eth_getLogs' ? formatFilter(call) : []),
    ...[address, contract, hash, name],
    ...(typeof number === 'number' ? [formatBlockParam(number)] : []),
    ...[formatPlace('above', above), formatPlace('down from', from), formatPlace('of', entry)],
  ]
  return parts.filter(isText).join(' ')
}

/** A Safe App can ask for anything, and what can't be shown must not fail the call */
const formatSafely = (args: Record<string, unknown>): string => {
  try {
    return formatArgs(args)
  } catch {
    return [args.method, '(with arguments that can not be shown)'].filter(isText).join(' ')
  }
}

/** The names of errors that say what there is not, which is an answer too, and frequent */
const NOT_THERE = ['Missing', 'NotThere', 'NoDataset', 'TooFarBehind', 'BelowHead']

/** The calls that are answered at the block of the state */
const AT_STATE = ['ownsSafe', 'ensAddress']
const RPC_AT_STATE = /^eth_(call|getBalance|getCode|getStorageAt|getTransactionCount)$/

type Interval = [start: number, end: number]

const getLength = (intervals: Interval[]) => intervals.reduce((sum, [start, end]) => sum + end - start, 0)

/** Many reads are under way at once, and time counts once */
const addInterval = (intervals: Interval[], [start, end]: Interval): Interval[] => {
  const isApart = ([from, to]: Interval) => to < start || from > end
  const joined = intervals.filter((other) => !isApart(other))
  return [
    ...intervals.filter(isApart),
    [Math.min(start, ...joined.map(([from]) => from)), Math.max(end, ...joined.map(([, to]) => to))],
  ]
}

/** Closed by the app, and not as it stopped answering */
const isPlannedEnd = (error: unknown) => error instanceof ClosedError && !(error instanceof StuckError)

/** For one worker */
export class SwarmDebugLog {
  private state = ''
  private summary?: ReturnType<typeof setTimeout>
  private group: Read[] = []
  private groupTimer?: ReturnType<typeof setTimeout>
  /** When something was read from each source, on the worker's clock */
  private readonly busy = new Map<string, Interval[]>()
  private cached = 0

  constructor() {
    log('info', 'the reader starts')
  }

  note(text: string, level: Level = 'info') {
    log(level, text)
  }

  /** The block that contracts are called at from now on. `time` in seconds */
  setState(block: number, time: number) {
    const state = `block ${formatBlock(block)} ${formatBlockTime(time)}`
    if (state === this.state) return
    this.state = state
    log('info', `the state is read at ${state}`)
  }

  close(reason: Error) {
    clearTimeout(this.summary)
    this.endGroup()
    this.summarize()
    log(isPlannedEnd(reason) ? 'info' : 'warn', `the reader ends: ${reason.message}`)
  }

  async timed<T>(op: string, args: Record<string, unknown>, answer: Promise<T>): Promise<T> {
    const start = performance.now()
    const isAtState = AT_STATE.includes(op) || (op === 'rpc' && isText(args.method) && RPC_AT_STATE.test(args.method))
    const where = isAtState && this.state ? ` at ${this.state}` : ''
    const what = [op, formatSafely(args)].filter(Boolean).join(' ') + where
    const took = () => formatMs(performance.now() - start)
    try {
      const value = await answer
      const { error, atBase } = (value ?? {}) as Answer
      // It was answered, but with less than what was asked for
      const problem = op === 'rpc' ? '' : formatProblem(error ?? atBase)
      // Contracts are asked for what they may not have, so one that reverts is nothing special
      if (op === 'rpc' && typeof error === 'object' && error?.code === REVERTED)
        log('debug', `${what}: ${took()}, reverted`)
      else if (op === 'rpc' && error) log('warn', `${what}: ${took()}, error: ${formatProblem(error)}`)
      else if (problem) log('info', `${what}: ${took()}, ${problem}`)
      else log('debug', `${what}: ${took()}`)
      return value
    } catch (e) {
      const { name, message, stack } = e as Error
      // What was still asked for when the reader was closed
      if (name === 'ClosedError') {
        log(isPlannedEnd(e) ? 'debug' : 'warn', `${what}: ${took()}, ${message}`)
        throw e
      }
      const trace = (stack ?? '').split('\n').filter((line) => line && !(message && line.includes(message)))
      const text = `${what}: ${took()}, ${name}: ${message}`
      if (NOT_THERE.includes(name)) log('info', text)
      else log('warn', [text, ...trace].join('\n'))
      throw e
    }
  }

  onEvent(event: { name: string; [field: string]: any }) {
    if (event.name === 'debug') this.onLines(event.lines)
    else if (event.name === 'activity') {
      const kept = event.kept ?? this.cached
      cached += kept - this.cached
      this.cached = kept
    }
    // 0: they go on
    else if (event.name === 'budget' && event.msLeft > 0)
      log('info', `reads wait for Freedom Browser's limit: ${formatMs(event.msLeft)}`)
  }

  private onLines(news: Line[]) {
    const reads: Read[] = []
    for (const line of news) {
      if (line.t === 'read') {
        reads.push(line)
        this.onRead(line)
      } else if (line.t === 'retry') {
        log('warn', `read again from ${line.source}: ${line.address}: ${line.error}`)
      } else if (line.t === 'wasm') {
        const text = `wasm ${line.call}: ${formatMs(line.ms)}`
        if (line.error === undefined) log('info', text)
        // With the block, as what a module refuses says seldom which one it was
        else log('warn', `${text}${this.state && `, the state is at ${this.state}`}, error: ${line.error}`)
      } else {
        const calls = Object.entries(line.calls)
        log('debug', `wasm: ${calls.map(([name, [n, ms]]) => `${n} × ${name} ${formatMs(ms)}`).join(', ')}`)
      }
    }
    if (!reads.length) return
    this.group.push(...reads)
    this.groupTimer ??= setTimeout(() => this.endGroup(), _GROUP_TIME)
    clearTimeout(this.summary)
    this.summary = setTimeout(() => this.summarize(), _SUMMARY_AFTER)
  }

  private onRead(read: Read) {
    const { source, kind, address, at, ms, bytes, error } = read
    const result = error !== undefined ? `failed: ${error}` : bytes === null ? 'not there' : formatBytes(bytes)
    const level = error !== undefined ? 'warn' : ms > SLOW_READ ? 'info' : 'debug'
    log(level, `read ${kind} ${address} from ${source}: ${formatMs(ms)}, ${result}`)

    if (!totals.has(source)) totals.set(source, createTotals())
    const all = totals.get(source)!
    count(all, read)
    const before = this.busy.get(source) ?? []
    const after = addInterval(before, [at, at + ms])
    this.busy.set(source, after)
    all.ms += getLength(after) - getLength(before)
  }

  private endGroup() {
    const reads = this.group
    this.group = []
    clearTimeout(this.groupTimer)
    this.groupTimer = undefined
    for (const source of new Set(reads.map((read) => read.source))) {
      const group = reads.filter((read) => read.source === source)
      const sum = createTotals()
      group.forEach((read) => count(sum, read))
      const longest = Math.max(...group.map(({ ms }) => ms))
      log('info', `${formatTotals(sum)} from ${source}, the longest ${formatMs(longest)}`)
    }
  }

  private summarize() {
    totals.forEach((all, source) =>
      log('info', `since the page was loaded: ${formatTotals(all)} from ${source}, in ${formatMs(all.ms)}`),
    )
    if (cached > 0) log('info', `and ${cached} from what this browser keeps`)
  }
}
