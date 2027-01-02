/**
 * eth2swarm's worker (public/ethswarm/, copied by scripts/update-ethswarm.mjs): a light client, readers that
 * check every record against it, and an EVM, all in the browser. It reads Ethereum mainnet from a Swarm node
 * and answers a small subset of JSON-RPC over what it verified. No RPC node is involved.
 */
import { defaultAbiCoder, getAddress, hexlify, hexZeroPad, id, keccak256 } from 'ethers/lib/utils'
import { getAnchorExpiry } from './anchor'
import { CATALOG, type CatalogAnswer, type SwarmSources, toSources } from './catalog'
import { isDebug, SwarmDebugLog } from './debugLog'
import { ClosedError, DroppedError, ExpiredError, StuckError } from './errors'
import { addBlockTimes } from './format'
import { NO_ANSWER, REVERTED } from './reader'
import { WETH } from './prices'

const ASSETS = '/ethswarm'

/** Older blocks and address indexes, published under other keys than the newest: see `addOlderSources` */
const OLDER_SOURCES = '/ethswarm-older.json'

/** The block every state read answers at, and the blocks the transaction history starts and ends at. */
export type SwarmBase = {
  block: number
  blockHash: string
  timestamp: number
  firstBlock: number
  /** Transactions are published once they are final, so this is before `block` where that is a newer one */
  lastBlock: number
  lastTimestamp: number
  lastBlockHash?: string
  /** The older block that Swarm has the whole state of, where `block` is a newer one */
  snapshot?: { block: number; timestamp: number }
  /** `block` is not final yet: the chain can still drop it for another one */
  isHead?: boolean
  /** Why `block` is that older one, to go after "because" */
  snapshotReason?: string
}

/** An account at the newest block the node has it for */
export type NewestAccount = {
  block: number
  timestamp: number
  balance: bigint
  isFinal: boolean
  /** How far the block was behind the chain when it was read, in seconds, where that is more than a few minutes */
  behind?: number
  /** Proved: its storage and its code are the same as at the state block, so what was read of them there still holds */
  isUnchanged: boolean
}

export type SwarmNode = {
  kind: 'http' | 'freedom'
  url?: string
  why: string
  probe?: boolean
  /** Freedom Browser only: the user connected this site, so it may read more */
  connected?: boolean
}

export type RpcAnswer = { result: unknown } | { error: { code: number; message: string; data?: unknown } }

/** Where the address index names an address: a block, and a transaction's position in it plus one */
export type SwarmPlace = { block: number; slot: number }

/** `roles`: how the address appears there, as bits (`ROLE`) */
export type SwarmEntry = SwarmPlace & { roles: number; state: 'claim' | 'above' | 'outside' | 'head' }

/** Blocks that no address index covers */
export type IndexGap = { first: number; last: number }

/** Newest first. `state` says whether the block can be read: not `above` the verified ones, nor `outside` the history. `head`: in one that is not final */
export type SwarmEntries = {
  entries: SwarmEntry[]
  more: boolean
  /** The first block the index covers */
  indexFirst: number
  /** Blocks among the entries that no index covers: an older one may be there only in part yet */
  gaps?: IndexGap[]
  /** Blocks of older parts of the index that the node did not return: the entries end above them */
  unread?: IndexGap | null
  /** The first block of the oldest source of blocks */
  blocksFirst: number
}

/** The gaps of `page` and of those before it, newest first. Pages can name the same one, or more or less of it */
export const addGaps = (gaps: IndexGap[], page: SwarmEntries): IndexGap[] =>
  [...gaps, ...(page.gaps ?? [])]
    .sort((a, b) => b.last - a.last)
    .reduce<IndexGap[]>((joined, { first, last }) => {
      const newer = joined[joined.length - 1]
      if (!newer || last < newer.first - 1) return [...joined, { first, last }]
      return [...joined.slice(0, -1), { first: Math.min(newer.first, first), last: newer.last }]
    }, [])

const isNewer = (a: SwarmPlace, b: SwarmPlace) => a.block > b.block || (a.block === b.block && a.slot > b.slot)

/** Where `readNewerEntries` goes on after the first page of an index. Undefined where that has nothing to go by */
export const getNewestPlace = ({ entries, more }: SwarmEntries): SwarmPlace | undefined =>
  entries.find(({ state }) => state !== 'above') ?? (more ? undefined : { block: 0, slot: 0 })

/** What the index has by now after `newest`, newest first, but not what is after the verified blocks */
export const readNewerEntries = async (
  read: (before: SwarmPlace | null) => Promise<SwarmEntries>,
  newest: SwarmPlace,
): Promise<SwarmEntry[]> => {
  const found: SwarmEntry[] = []
  for (let before: SwarmPlace | null = null; ; ) {
    const { entries, more }: SwarmEntries = await read(before)
    const newer = entries.filter((entry) => isNewer(entry, newest))
    found.push(...newer.filter(({ state }) => state !== 'above'))
    if (!more || newer.length < entries.length || !entries.length) return found
    const { block, slot } = entries[entries.length - 1]
    before = { block, slot }
  }
}

/** A transaction with its receipt, all from a verified block */
export type SwarmTransaction = {
  header: { number: number; timestamp: number; hash?: string }
  tx: {
    hash: string
    /** Its position in the block */
    index?: number
    from: string
    to: string | null
    value: bigint
    input: string
    status: number | null
    logs: Array<{ index: number; address: string; topics: string[]; data: string }>
  }
}

/** The blocks and the address index the node has, newest source first. `last` is null for the one that goes on */
type Ranges = Array<{ first: number; last: number | null }>
/** `unsure`: blocks that the node may or may not have, as it did not answer */
export type SwarmReach = Record<'blocks' | 'index', Ranges> & { unsure?: Ranges }

export type SwarmHeader = { number: number; hash: string; parentHash: string; timestamp: number }

/** The newest blocks, which are not final yet, or not in the index of the final ones: `above` is the last of those */
export type SwarmHeadSource = {
  /**
   * What the publisher's index of these blocks names, which has nothing that reaches the address only through another
   * contract. Null where no newer block is within reach, and an error where there is no index
   */
  entries: (
    address: string,
    above: { block: number; hash: string },
  ) => Promise<{ entries: SwarmEntry[]; block: number; hash: string; timestamp: number; finalBlock: number } | null>
  /** Undefined where the block has no such transaction */
  transaction: (address: string, entry: SwarmEntry) => Promise<SwarmTransaction | undefined>
  /**
   * From the newest down, or from `from` on. `reaches`: they join `above`. Otherwise `next` is where to go on, or null
   * where the node does not return the next one
   */
  headers: (
    above: { block: number; hash: string },
    from: { block: number; hash: string } | null,
    count: number,
  ) => Promise<{
    headers: SwarmHeader[]
    reaches: boolean
    next: { block: number; hash: string } | null
    finalBlock: number
  } | null>
  /** Those of a block that name the address */
  transactions: (address: string, block: Pick<SwarmHeader, 'number' | 'hash'>) => Promise<SwarmTransaction[]>
}

/** An address's history. It may miss something, as the index is its publisher's word, but what it gives is verified */
export type SwarmHistorySource = {
  entries: (address: string, before: SwarmPlace | null, limit: number) => Promise<SwarmEntries>
  /** Fails with an error named `Missing` when the node does not have the block */
  transaction: (place: SwarmPlace) => Promise<SwarmTransaction>
  /** The answer may be a minute old, unless it is to be `fresh` */
  reach: (fresh?: boolean) => Promise<SwarmReach>
  head?: SwarmHeadSource
}

/**
 * One entry for each place, with the roles of all. The index names one twice when another address in the transaction
 * has the same fingerprint, 8 bytes of a hash, as this one. Such an address can be searched for, so without this someone
 * could have a transaction counted twice.
 */
export const mergeEntries = (entries: SwarmEntry[]): SwarmEntry[] =>
  entries.reduce<SwarmEntry[]>((merged, entry) => {
    const last = merged[merged.length - 1]
    if (last?.block !== entry.block || last.slot !== entry.slot) return [...merged, entry]
    return [...merged.slice(0, -1), { ...last, roles: last.roles | entry.roles }]
  }, [])

/** What to look up in ENS: the primary name of an address */
export type EnsLookup = { address: string }

/** The address that a name had at a block. Null where its owner has set none */
export type NameAddress = { address: string | null; block: number; timestamp: number }

/** Safes that an index names for an owner, as of a final block. It can lack some, and name some that are not theirs */
export type OwnerClaims = {
  block: number
  timestamp: number
  safes: string[]
  /** From where to go on, null at the end */
  next: number | null
}

/** Whether an address is an owner of a Safe at `block`. `unknown`: that could not be read, which does not mean no */
export type OwnerCheck = { block: number } & (
  | { result: 'owner'; threshold: number; owners: number; version: string }
  | { result: 'notOwner' }
  /** No Safe, or none of a version that the app knows: at this block, asking again gives the same */
  | { result: 'notKnown' }
  /** Has the storage of a Safe of this owner, but not the code of one that the app knows */
  | { result: 'otherCode' }
  | { result: 'unknown'; reason: string }
)

export type SwarmOwnerSource = {
  /** Fails with the name `NoDataset` where no source of the index is known */
  find: (owner: string, from?: number) => Promise<OwnerClaims>
  check: (owner: string, safe: string) => Promise<OwnerCheck>
}

export type SwarmConnection = {
  base: SwarmBase
  /** The node the state is read from, as shown to the user */
  node: string
  sources: SwarmSources
  rpc: (method: string, params: unknown[]) => Promise<RpcAnswer>
  /** `eth_call` at `base.snapshot`, which takes far fewer reads. Only to find out what is worth asking at `base` */
  snapshotCall: (to: string, data: string) => Promise<string | undefined>
  /**
   * The same node with all state from the older block, in one step: from then on this connection answers nothing more,
   * so that no value of the newer block gets among those of the older one
   */
  toSnapshot: (reason: string) => Promise<SwarmConnection>
  /**
   * Moves all state reads to the newest block there is, and gives that one, which can be the same as before. What was
   * read before is of the block before. Undefined where that could not be found out, so that nothing changed
   */
  toNewest: () => Promise<SwarmBase | undefined>
  /** Undefined when the node has nothing newer than the state block */
  newestAccount: (address: string) => Promise<NewestAccount | undefined>
  history: SwarmHistorySource
  owners: SwarmOwnerSource
  /** Of a block's verified header, in seconds. Fails when the node does not have it */
  blockTime: (block: number) => Promise<number>
  /** The primary name of an address, which is checked to point back to it */
  ens: (lookup: EnsLookup) => Promise<string | undefined>
  /** Fails where the name has no address that can be verified here */
  ensAddress: (name: string) => Promise<NameAddress>
  close: () => void
  /** Until when a browser without a newer state can start from the block built into the app, in seconds */
  expires?: number
}

/** Freedom Browser's own node, which lets a site read only so much a minute, and more once the user connected it. */
export type FreedomSource = {
  connected: boolean
  /** Until when reads wait for the next minute's share, or did at last, in ms */
  waitUntil?: number
  /** Asks the user, in a prompt of Freedom Browser's own. False when they declined */
  connect: () => Promise<boolean>
}

/** What Freedom Browser's limit was used for in the current minute */
export type FreedomUsage = {
  reads: number
  maxReads: number
  bytes: number
  maxBytes: number
  /** When that was so, and when the minute ends, in ms */
  at: number
  until: number
}

export type SwarmOptions = {
  /** The URL of the only node to use */
  chosen?: string
  /** Use Freedom Browser's own node, and no other */
  freedomOnly?: boolean
  /** The Safe that is open: whether the newer state can be read is tried on it, as it is read next anyway */
  getSafeAddress?: () => string | undefined
  onFreedom?: (source: FreedomSource | undefined) => void
  /** At most once a second while it is read through Freedom Browser */
  onFreedomUsage?: (usage: FreedomUsage | undefined) => void
  /** Nothing is answered any more, now or later. While it still connects, that fails as well */
  onStuck?: () => void
}

type NodeModule = {
  nodeCandidates: (options: { chosen: string | null; freedom: boolean; location: Location }) => SwarmNode[]
  parseNodeUrl: (text: string) => { url: string; error?: undefined } | { url?: undefined; error: string }
  mixedContent: (pageProtocol: string, nodeUrl: string) => string | null
  sharedOrigin: (location: Location) => boolean
}
type ConfigModule = { parseConfig: (text: string) => Record<string, unknown> }
type FreedomModule = {
  isFreedom: (swarm: unknown) => boolean
  serveFreedom: (worker: Worker, swarm: unknown) => () => void
  /** Null when Freedom does not say */
  freedomConnected: (swarm: unknown) => Promise<boolean | null>
  /** False when the user declined */
  connectFreedom: (swarm: unknown) => Promise<boolean>
}

/** A follower that keeps up is seconds behind the chain, and a finalized block is some 15 minutes old */
const BEHIND_FROM = 5 * 60

/** Several owners: whichever the node has, as one may have published to it what another published elsewhere */
type OlderSource = { owner: string | string[]; first: number; last: number }
type OlderSources = Partial<
  Record<'blocks1' | 'addr1', { older: OlderSource[]; newestOwner: string; newestFirst: number }>
> & {
  /** Owners of newer versions of the accounts, beside the one in the reader's own configuration: a node may lack its */
  state1Versions?: string[]
}

/**
 * Puts the `older` sources of public/ethswarm-older.json, oldest first, before the one in the reader's own
 * configuration, which is `newestOwner`'s and starts at block `newestFirst`. Each has its owner's address, or
 * several, and its first and last block. `parseConfig` checks them. A node may lack them, or have only some of their blocks yet.
 */
export const addOlderSources = (configText: string, olderText: string): string => {
  const config = JSON.parse(configText)
  const { state1Versions, ...datasets } = JSON.parse(olderText) as OlderSources
  if (state1Versions) config.state1Versions = [...new Set([...(config.state1Versions ?? []), ...state1Versions])]
  for (const [dataset, source] of Object.entries(datasets)) {
    const { older, newestOwner, newestFirst } = source
    if (!older.length) continue
    if (config.owners[dataset] !== newestOwner) throw new Error(`The newest source of ${dataset} is another one now`)
    config.owners[dataset] = [...older, { owner: newestOwner, first: newestFirst }]
  }
  return JSON.stringify(config)
}

/** The configuration with the further sources, each on its own and only if nothing is wrong with it: the state needs none */
export const getConfigText = async (
  configText: string,
  readOlder: () => Promise<string>,
  parseConfig: ConfigModule['parseConfig'],
): Promise<string> => {
  let result = configText
  try {
    for (const [name, source] of Object.entries(JSON.parse(await readOlder()))) {
      try {
        const withSource = addOlderSources(result, JSON.stringify({ [name]: source }))
        parseConfig(withSource)
        result = withSource
      } catch (e) {
        console.warn(`Swarm is read without ${name} of ethswarm-older.json:`, e)
      }
    }
  } catch (e) {
    console.warn('Swarm is read without ethswarm-older.json:', e)
  }
  return result
}

// Served as they are: webpack must not bundle them, the worker loads its modules by URL.
const load = <T>(name: string): Promise<T> => import(/* webpackIgnore: true */ `${ASSETS}/src/${name}`)

/** Checks a node URL as typed. Resolves to the URL to keep, or throws an error that says what is wrong. */
export const checkNodeUrl = async (text: string): Promise<string> => {
  const { parseNodeUrl, mixedContent } = await load<NodeModule>('node.mjs')
  const parsed = parseNodeUrl(text)
  if (parsed.error !== undefined) throw new Error(parsed.error)
  const mixed = mixedContent(location.protocol, parsed.url)
  if (mixed) throw new Error(mixed)
  return parsed.url
}

const getFreedom = (): unknown => (window as { swarm?: unknown }).swarm

export const isFreedomBrowser = (): boolean =>
  typeof window !== 'undefined' &&
  (getFreedom() as { isFreedomBrowser?: unknown } | undefined)?.isFreedomBrowser === true

const HEALTH_TIMEOUT = 10_000

const isAlive = async (url: string): Promise<boolean> => {
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), HEALTH_TIMEOUT)
  try {
    return (await fetch(`${url}/health`, { signal: abort.signal })).ok
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

type BaseBlock = Pick<SwarmBase, 'block' | 'blockHash' | 'timestamp' | 'firstBlock'> & {
  noWholeBase?: boolean
  /** Why it is the block of the snapshot. Null: it is a newer one */
  atBase: { name: string; message: string } | null
  /** The block of the snapshot */
  base: { block: number; timestamp: number }
  isFinal?: boolean
}

type AccountVersion = {
  block: number
  timestamp: number
  /** Null: there is no such account */
  account: { balance: bigint } | null
  /** Not finalized yet */
  head: boolean
  unchanged?: boolean
  /** In seconds. Not of the state block */
  behind?: number
  /** The node does not hold this account */
  outside?: boolean
}

type EnsAnswer = {
  /** 'offchain': the name is kept by a web gateway (EIP-3668), which proves nothing here */
  status: string
  reason?: string
  block: number
  timestamp: number
  name?: string | null
  address?: string | null
}

type Reply = {
  type: string
  id: number
  ok: boolean
  value?: unknown
  error?: { name: string; message: string; stack?: string }
}

/** What the worker says on its own */
type WorkerEvent = { type: 'event'; name: string }

/** How often it is looked whether the worker still answers, while something is asked of it, in ms */
export const _WATCH_DELAY = 5_000
/** Asked whether it is there once it said nothing for this long */
const PING_AFTER = 10_000
/** Then it is taken as stopped. It answers nothing while it computes, which takes a slow phone seconds */
export const _SILENCE_LIMIT = 40_000
/** The same before its first answer, as its modules have to load */
export const _START_LIMIT = 5 * 60_000
/**
 * The same for one that is there, but neither gets anything from the node nor answers any call, not even that a read
 * failed. A single read is given up after about a minute, however often it is made again, but may have to queue first
 */
export const _IDLE_LIMIT = 5 * 60_000
/** The same where what it waits for may take long */
export const _LONG_IDLE_LIMIT = 15 * 60_000

const isEvent = (data: Reply | WorkerEvent): data is WorkerEvent => data?.type === 'event'
const isReply = (data: Reply | WorkerEvent): data is Reply => data?.type === 'reply'

/** How long the start waits for what only the debug log needs, in ms */
const DEBUG_WAIT = 10_000

class WorkerCalls {
  readonly worker: Worker
  /** Why nothing is answered any more */
  dead?: Error
  private hasAnswered = false
  private nextId = 1
  private debugCall?: number
  private pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>()
  /** One that is not waited for any more. It can still be answered, for the debug log */
  private dropped?: { resolve: (value: any) => void; reject: (error: Error) => void }
  private readonly pings = new Set<number>()
  /** For how long nothing was heard of it, in ms */
  private silence = 0
  /** The same for anything but that it is there */
  private idle = 0
  private watch?: ReturnType<typeof setInterval>
  private isPatient = false

  constructor(private readonly onStuck: () => void, private readonly debug?: SwarmDebugLog) {
    this.worker = new Worker(`${ASSETS}/src/worker.mjs`, { type: 'module' })
    this.worker.addEventListener('message', ({ data }: MessageEvent<Reply | WorkerEvent>) => {
      this.silence = 0
      const isDebugEvent = isEvent(data) && data.name === 'debug'
      // Other messages have ids of their own. The debug log must not change what is taken as stopped
      if (!isDebugEvent && !(isReply(data) && this.pings.delete(data.id))) this.idle = 0
      if (isEvent(data)) this.debug?.onEvent(data)
      if (!isReply(data)) return
      // Not by the answer that only the debug log asks for: the modules load after it
      if (data.id !== this.debugCall) this.hasAnswered = true
      const call = this.pending.get(data.id) ?? (data.id === this.debugCall ? this.dropped : undefined)
      this.pending.delete(data.id)
      if (!this.pending.size) this.stopWatch()
      if (data.ok) {
        call?.resolve(data.value)
      } else {
        const { name, message, stack } = data.error ?? {}
        // The worker's own stack, which it sends with the debug log
        call?.reject(Object.assign(new Error(message), { name, ...(stack && { stack }) }))
      }
    })
    // Before the first answer this means that a module did not load: nothing will ever be answered
    this.worker.addEventListener('error', (event) => {
      const error = new Error(`The Swarm reader failed: ${event.message || 'one of its modules did not load'}`)
      if (!this.hasAnswered && !this.dead) {
        this.debug?.close(error)
        this.dead = error
      }
      this.fail(error)
    })
  }

  call<T>(op: string, args: Record<string, unknown> = {}): Promise<T> {
    if (this.dead) return Promise.reject(this.dead)
    const answer = new Promise<T>((resolve, reject) => {
      const id = this.nextId++
      if (op === 'debug') this.debugCall = id
      this.pending.set(id, { resolve, reject })
      this.worker.postMessage({ type: 'call', id, op, args })
      this.startWatch()
    })
    return this.debug ? this.debug.timed(op, args, answer) : answer
  }

  /** Its answer is not waited for any more: while a call is open, a reader that has nothing to do counts as stuck */
  dropDebugCall() {
    if (this.debugCall === undefined) return
    this.dropped = this.pending.get(this.debugCall)
    this.pending.delete(this.debugCall)
    if (!this.pending.size) this.stopWatch()
  }

  /** `isPatient`: what it waits for may take long */
  setPatient(isPatient: boolean) {
    this.isPatient = isPatient
    this.idle = 0
  }

  close(error = new ClosedError()) {
    if (!this.dead) this.debug?.close(error)
    this.worker.terminate()
    this.dead = error
    this.fail(error)
  }

  private startWatch() {
    if (this.watch) return
    this.silence = this.idle = 0
    let last = Date.now()
    this.watch = setInterval(() => {
      const now = Date.now()
      // The time that the whole page was stopped for does not count, nor does that in the background
      const passed = document.hidden ? 0 : Math.max(0, Math.min(now - last, 2 * _WATCH_DELAY))
      last = now
      this.silence += passed
      this.idle += passed
      if (
        this.idle >= (this.isPatient ? _LONG_IDLE_LIMIT : _IDLE_LIMIT) ||
        this.silence >= (this.hasAnswered ? _SILENCE_LIMIT : _START_LIMIT)
      ) {
        this.close(new StuckError())
        this.onStuck()
      } else if (passed && this.silence >= PING_AFTER) {
        // It knows no such operation and says so at once, which is all that is asked
        this.pings.add(this.nextId)
        this.worker.postMessage({ type: 'call', id: this.nextId++, op: 'ping', args: {} })
      }
    }, _WATCH_DELAY)
  }

  private stopWatch() {
    clearInterval(this.watch)
    this.watch = undefined
  }

  private fail(error: Error) {
    this.stopWatch()
    this.pending.forEach(({ reject }) => reject(error))
    this.pending.clear()
  }
}

/**
 * Tells the worker how much it may read through Freedom Browser, and the page whether it has to wait. `stop` ends the
 * latter.
 */
const watchFreedom = async (
  calls: WorkerCalls,
  { freedomConnected, connectFreedom }: FreedomModule,
  swarm: unknown,
  signal: AbortSignal,
  onFreedom: NonNullable<SwarmOptions['onFreedom']>,
  onFreedomUsage: NonNullable<SwarmOptions['onFreedomUsage']>,
): Promise<{ connected: boolean; stop: () => void }> => {
  let connected = (await freedomConnected(swarm)) === true
  let isStopped = false

  const show = (msLeft: number) => {
    if (signal.aborted || isStopped) return
    onFreedom({ connected, waitUntil: msLeft > 0 ? Date.now() + msLeft : undefined, connect })
  }

  const setConnected = async (value: boolean) => {
    connected = value
    const { msLeft } = await calls.call<{ msLeft: number }>('setFreedomBudget', { connected })
    show(msLeft)
  }

  const connect = async () => {
    const isAllowed = await connectFreedom(swarm)
    if (isAllowed) await setConnected(true)
    return isAllowed
  }

  const onEvent = async ({ data }: MessageEvent) => {
    if (data?.type !== 'event') return
    if (data.name === 'usage' && !signal.aborted) {
      const { requests, bytes, budget, msLeft } = data
      const at = Date.now()
      const until = at + msLeft
      onFreedomUsage({ reads: requests, maxReads: budget.requests, bytes, maxBytes: budget.bytes, at, until })
    }
    if (data.name !== 'budget') return
    show(data.msLeft)
    // The user can connect or disconnect the site in Freedom's own settings as well
    if (data.msLeft > 0) {
      const now = await freedomConnected(swarm)
      if (now !== null && !isStopped) setConnected(now).catch(() => {})
    }
  }
  calls.worker.addEventListener('message', onEvent)

  const stop = () => {
    isStopped = true
    calls.worker.removeEventListener('message', onEvent)
    onFreedom(undefined)
    onFreedomUsage(undefined)
  }

  show(0)
  return { connected, stop }
}

/** How long a header that could not be read is not asked for again, in ms */
const HEADER_RETRY_DELAY = 30_000

/** Reads a header once, unless its time is in `known` */
const createBlockTime = (calls: WorkerCalls, known: Array<[block: number, time: number]>) => {
  const times = new Map(known.map(([block, time]) => [block, Promise.resolve(time)]))
  /** Of a block whose header the worker has checked. One that is not final yet cannot be read by its number */
  const note = (block: number, time: number) => void times.set(block, Promise.resolve(time))

  const read = (block: number): Promise<number> => {
    const readHeader = async () => {
      const params = [`0x${block.toString(16)}`, false]
      const answer = await calls.call<RpcAnswer>('rpc', { method: 'eth_getBlockByNumber', params })
      const header = 'result' in answer ? (answer.result as { timestamp: string } | null) : null
      if (!header) throw new Error('its header could not be read')
      return Number(header.timestamp)
    }
    const time = times.get(block) ?? readHeader()
    times.set(block, time)
    time.catch(() => setTimeout(() => times.delete(block), HEADER_RETRY_DELAY))
    return time
  }
  return Object.assign(read, { note })
}

/** Of the entries of the index `control1`: an owner of a Safe. The others are of other contracts */
const SAFE_OWNER = 1

/**
 * Hashes of the code of a Safe's proxy, as the factories of Safe on mainnet make it. Storage alone proves no Safe: any
 * contract can hold the same values, and then do something else.
 *
 * Each is the keccak256 of what the named factory on mainnet answers to `proxyRuntimeCode()`. Those of 1.4.1 and 1.5.0 do
 * not have that: there it is of the end of `proxyCreationCode()`, from the last `60806040` to the last `0033`. Or take
 * it of `eth_getCode` of any proxy that the factory made.
 */
const SAFE_PROXY_CODES = [
  // 1.0.0: 0x12302fE9c02ff50939BaAaaf415fc226C078613C
  '0xf8fffcb9b9c73fbc4ffb6dc52f0001fa998951e0d4177894b1b899f7732b6eaf',
  // 1.1.1, and 1.2.0, which has no factory of its own: 0x76E2cFc1F5Fa8F6a5b3fC4c8F4788F0116861F9B
  '0xaea7d4252f6245f301e540cfbee27d3a88de543af8e49c5c62405d5499fab7e5',
  // 1.3.0: 0xa6B71E26C5e0845f74c812102Ca7114b6a896AB2 and 0xC22834581EbC8527d974F8a1c97E1bEA4EF910BC
  '0xb89c1b3bdf2cf8827818646bce9a8f6e372885f8c55e5c07acbd307cb133b000',
  // 1.4.1: 0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67
  '0xd7d408ebcd99b2b70be43e20253d6d92a8ea8fab29bd3be7f55b10032331fb4c',
  // 1.5.0: 0x14F2982D601c9458F93bd70B218933A6f8165e7b
  '0x4e381985ca68b3e5d27b4425fa581c19cf33146d3f887a3cfca96f55528ea46f',
]
/** Entries of the index that one read takes. Anyone can add to an address's */
const MAX_CLAIMS = 1000

type ControlClaims = {
  block: number
  timestamp: number
  entries: Array<{ contract: string; kind: number }>
  /** What the index covers */
  kinds: Array<{ kind: number }>
  next: number | null
}
type ControlCheck = { block: number } & (
  | { result: 'controls'; threshold: bigint; owners: bigint; version: string; codeHash: string }
  /** `notListed`: no Safe, or one of a version that the reader does not know. Its owners were not looked at */
  | { result: 'refuted'; reason: string }
  | { result: 'unproven'; error: string }
  /** Where the reader has no base of the whole state */
  | { result?: undefined; noWholeBase: true }
)

type NewestLogBlock = { block: number; blockHash?: string; timestamp: number }

/** `state` is `head` for those that are not final */
type HeadEntries = {
  entries: SwarmEntry[]
  /** The newest block that they reach */
  from: { block: number; hash: string }
}
type HeadTransactions = { header: SwarmHeader; txs: SwarmTransaction['tx'][] }
type HeadPage = {
  headers: SwarmHeader[]
  reaches: boolean
  next: { block: number; hash: string } | null
  final: number
}
/** Sent to it, logged by it, or named in a log: the roles that a history lists, whose blocks are read ahead */
const LISTED = 0x0e

const LIMITED_BY_FREEDOM = 'Freedom Browser lets a site read too little for newer ones until you connect it'

const getSnapshotReason = ({ name, message }: { name: string; message: string }): string => {
  if (name === 'NoVersion') return 'this Swarm node has no newer ones'
  if (name === 'NoStorage') return 'this Swarm node has newer accounts, but not the newer storage of contracts'
  return `newer ones could not be read (${message})`
}

/** Where Solidity keeps the first entry of a Safe's list, which is a mapping at `position` */
const toListStart = (position: number) => keccak256(defaultAbiCoder.encode(['uint256', 'uint256'], [1, position]))

/**
 * What the app asks of a Safe on every page: read in one go, as each read of its own waits for a hundred records. It
 * only saves time. A contract that keeps something else there is read right all the same
 */
const SAFE_SLOTS = [
  // The implementation, the number of owners, the threshold and the nonce
  ...[0, 3, 4, 5].map((position) => hexZeroPad(hexlify(position), 32)),
  // Modules and owners
  ...[1, 2].map(toListStart),
  ...['guard_manager.guard.address', 'fallback_manager.handler.address'].map(id),
]

/**
 * The first reads on the node in use, from the sources in the catalog where the node has it. What the catalog names is
 * only its publisher's word: where nothing can be read there, the sources that are built into the app are tried.
 */
const readStart = async (
  calls: WorkerCalls,
  /** Contracts of which the first that exists is read to see whether the node has the newer state. None: do not try */
  newer: { probes: string[]; slots?: string[]; head?: boolean },
): Promise<{ base: BaseBlock; last: NewestLogBlock; sources: SwarmSources }> => {
  const read = async (sources: SwarmSources) => {
    // Neither needs the other, and each takes seconds
    const last = calls.call<NewestLogBlock>('newestLogBlock')
    last.catch(() => {})
    const base = await calls.call<BaseBlock | null>('stateBlock', newer)
    if (!base || base.noWholeBase) throw new Error('it does not hold the whole state of Ethereum mainnet')
    return { base, last: await last, sources }
  }

  const answer = await calls.call<CatalogAnswer>('catalog', CATALOG).catch((error: Error) => {
    if (calls.dead) throw error
    return { used: false, index: null, updated: null, stale: null, newer: [], error }
  })
  const sources = toSources(answer)
  if (sources.from === 'build') return read(sources)
  try {
    return await read(sources)
  } catch (e) {
    // Also when this copy is `Stale`: what the light client kept is its publisher's, and the built-in one may have some
    if (calls.dead) throw e
    console.warn('The state could not be read from the sources in the catalog:', e)
    await calls.call('catalog', {})
    return read({ from: 'build', reason: 'the state could not be read from the sources in the catalog' })
  }
}

/**
 * Starts the worker on the first node that has the whole state: the one the user chose, and only that one, or
 * else the node that served this page, Freedom Browser's node, or the public gateway, in this order.
 */
export const connectSwarm = async (
  {
    chosen,
    freedomOnly,
    getSafeAddress,
    onFreedom = () => {},
    onFreedomUsage = () => {},
    onStuck = () => {},
  }: SwarmOptions,
  signal: AbortSignal,
): Promise<SwarmConnection> => {
  const getText = async (url: string) => {
    const res = await fetch(url)
    if (!res.ok) throw new Error(`The Swarm reader's configuration did not load: HTTP ${res.status}`)
    return res.text()
  }
  const [nodes, { parseConfig }, freedom, baseConfig] = await Promise.all([
    load<NodeModule>('node.mjs'),
    load<ConfigModule>('config.mjs'),
    load<FreedomModule>('freedom.mjs'),
    getText(`${ASSETS}/config.json`),
  ])
  const configText = await getConfigText(baseConfig, () => getText(OLDER_SOURCES), parseConfig)
  if (signal.aborted) throw new ClosedError()
  const expires = getAnchorExpiry(JSON.parse(configText).anchor.period)

  const swarm = getFreedom()
  // The node that serves this page (`probe`) comes before Freedom Browser's own: a page opened from a node that
  // holds the state should read it there
  const candidates: SwarmNode[] = freedomOnly
    ? [{ kind: 'freedom', why: 'chosen by the user' }]
    : chosen
    ? [{ kind: 'http', url: chosen, why: 'chosen in the settings' }]
    : nodes
        .nodeCandidates({ chosen: null, freedom: freedom.isFreedom(swarm), location })
        .sort((a, b) => Number(!!b.probe) - Number(!!a.probe))

  const debug = isDebug() ? new SwarmDebugLog() : undefined
  const calls = new WorkerCalls(onStuck, debug)
  signal.addEventListener('abort', () => calls.close())
  let stopFreedom = () => {}

  const failures: string[] = []
  try {
    let started = false
    let wasFreedom = false
    for (const node of candidates) {
      const name = node.kind === 'freedom' ? 'Freedom Browser' : node.url ?? ''
      try {
        if (node.probe && !(await isAlive(name))) throw new Error('it does not answer')
        // Freedom Browser lets reads wait for as long as it wants, for its limits or for the user, and these hold up
        // those of the next node. And while there is another node to try, one that gives nothing must fail by itself
        wasFreedom ||= node.kind === 'freedom'
        const isPatient = wasFreedom || node !== candidates[candidates.length - 1]
        // At first its own modules load from where the page is, which takes a slow connection minutes
        calls.setPatient(isPatient || !started)
        if (node.kind === 'freedom') {
          // For as long as the worker runs: reads that wait in its queue are still made for this node after another
          // one was chosen, and each holds a place there until it is answered
          freedom.serveFreedom(calls.worker, swarm)
          const { connected, stop } = await watchFreedom(calls, freedom, swarm, signal, onFreedom, onFreedomUsage)
          stopFreedom = stop
          Object.assign(node, { connected })
        }

        debug?.note(`reads from ${name}: ${node.why}`)
        if (started) {
          await calls.call('setNode', { node })
        } else {
          // Before the start, as its reads are of interest too, but the start does not depend on it
          if (debug) {
            const lines = calls.call('debug').catch((e: Error) => {
              if (!calls.dead) debug.note(`the log has nothing from within the reader: ${e.message}`, 'warn')
            })
            let timer: ReturnType<typeof setTimeout> | undefined
            const late = new Promise<void>((resolve) => {
              timer = setTimeout(() => {
                debug.note('the log can lack the reads: the code for them is loading for too long', 'warn')
                calls.dropDebugCall()
                resolve()
              }, DEBUG_WAIT)
            })
            await Promise.race([lines, late]).finally(() => clearTimeout(timer))
          }
          await calls.call('init', {
            // Its index of the newest blocks is asked for. Where its publisher has none, that says so
            config: { ...parseConfig(configText), addrTip: true },
            node,
            shared: nodes.sharedOrigin(location),
            // The first reads of a Safe are calls
            evm: true,
          })
          started = true
          calls.setPatient(isPatient)
        }

        const isLimited = node.kind === 'freedom' && !node.connected
        // Asked for only now: when the page begins to load, the router does not know the Safe yet
        const safeAddress = getSafeAddress?.()
        const getProbes = (safe?: string) => ({
          ...(safe ? { probes: [safe, WETH], slots: SAFE_SLOTS } : { probes: [WETH] }),
          head: true,
        })
        const {
          base: found,
          last,
          sources,
        } = await readStart(calls, isLimited ? { probes: [] } : getProbes(safeAddress))

        const blockTime = createBlockTime(calls, [
          [found.block, found.timestamp],
          [found.base.block, found.base.timestamp],
          [last.block, last.timestamp],
        ])
        /** The errors that the app shows say when the blocks in them were */
        const call = async <T>(op: string, args?: Record<string, unknown>, expected?: string): Promise<T> => {
          try {
            return await calls.call<T>(op, args)
          } catch (e) {
            const error = e as Error
            if (error.name === expected) throw error
            error.message = await addBlockTimes(error.message, blockTime)
            throw error
          }
        }

        const { block, blockHash, timestamp, firstBlock, atBase, base: snapshot, isFinal = true } = found
        debug?.setState(block, timestamp)
        const start: SwarmBase = {
          ...{ block, blockHash, timestamp, firstBlock, lastBlock: last.block, lastTimestamp: last.timestamp },
          lastBlockHash: last.blockHash,
          ...(atBase ? { snapshotReason: isLimited ? LIMITED_BY_FREEDOM : getSnapshotReason(atBase) } : { snapshot }),
          ...(!isFinal && { isHead: true }),
        }

        const createConnection = (startBase: SwarmBase): SwarmConnection => {
          let base = startBase
          let isReplaced = false
          /** What was asked before the state block changed can be answered after it */
          const callHere = async <T>(op: string, args?: Record<string, unknown>): Promise<T> => {
            const check = () => {
              if (isReplaced) throw new ClosedError()
            }
            check()
            try {
              const value = await call<T>(op, args)
              check()
              return value
            } catch (e) {
              check()
              throw e
            }
          }
          return {
            base,
            toNewest: async () => {
              const [found, last] = await Promise.all([
                callHere<BaseBlock | null>('stateBlock', getProbes(getSafeAddress?.())).then((found) => {
                  // The worker calls there from now on
                  if (found && !found.noWholeBase) debug?.setState(found.block, found.timestamp)
                  return found
                }),
                callHere<NewestLogBlock>('newestLogBlock').catch(() => undefined),
              ])
              if (!found || found.noWholeBase) return
              // The one before stays, unless the chain dropped it and there is no other
              if (found.atBase) throw new DroppedError()
              const { block, blockHash, timestamp, isFinal, base: snapshot } = found
              blockTime.note(block, timestamp)
              base = {
                ...{ block, blockHash, timestamp, firstBlock: base.firstBlock, snapshot },
                lastBlock: last?.block ?? base.lastBlock,
                lastTimestamp: last?.timestamp ?? base.lastTimestamp,
                lastBlockHash: last ? last.blockHash : base.lastBlockHash,
                ...(isFinal === false && { isHead: true }),
              }
              return base
            },
            node: name,
            sources,
            toSnapshot: async (snapshotReason) => {
              isReplaced = true
              const found = await call<BaseBlock | null>('stateBlock')
              if (!found || found.noWholeBase) throw new Error('the node does not hold the whole snapshot any more')
              const { block, blockHash, timestamp } = found
              debug?.setState(block, timestamp)
              const { firstBlock, lastBlock, lastTimestamp, lastBlockHash } = base
              return createConnection({
                ...{ block, blockHash, timestamp, firstBlock, lastBlock, lastTimestamp, lastBlockHash, snapshotReason },
              })
            },
            snapshotCall: async (to, data) => {
              const { status, output } = await callHere<{ status?: string; output: string }>('baseCall', { to, data })
              // As for a node that has no whole snapshot any more, which is no answer of the contract
              if (!status) throw new Error('the snapshot could not be read')
              return status === 'done' ? output : undefined
            },
            rpc: async (method, params) => {
              const answer = await callHere<RpcAnswer>('rpc', { method, params })
              // A revert has the contract's own text
              if (!('error' in answer) || answer.error.code === REVERTED) return answer
              return { error: { ...answer.error, message: await addBlockTimes(answer.error.message, blockTime) } }
            },
            newestAccount: async (address) => {
              const found = await callHere<AccountVersion | null>('newestAccount', { address })
              if (!found || found.outside || found.block <= base.block) return
              const { block, timestamp, account, head, unchanged, behind = 0 } = found
              return {
                block,
                timestamp,
                balance: account?.balance ?? BigInt(0),
                isFinal: !head,
                behind: behind > BEHIND_FROM ? behind : undefined,
                isUnchanged: unchanged === true,
              }
            },
            history: {
              entries: async (address, before, limit) => {
                const page = await call<SwarmEntries>('addressEntries', { address, before, limit })
                return { ...page, entries: mergeEntries(page.entries) }
              },
              // Without the times, which take a read: that a block is missing is expected, and shown in words of our own
              transaction: ({ block, slot }) => call('txAt', { number: block, index: slot - 1 }, 'Missing'),
              reach: (fresh = false) => call('historyReach', { fresh }),
              head: {
                entries: async (address, above) => {
                  const found = await call<HeadEntries | null>(
                    'addressHead',
                    { address, above, listed: LISTED },
                    'Missing',
                  )
                  if (!found) return null
                  const { entries, from } = found
                  // Its time is in no answer yet, but in the header, which was read for it
                  const newest = await call<HeadPage | null>('headSince', { above, from, count: 1 })
                  const header = newest?.headers[0]
                  if (!header) return null
                  const { number, hash, timestamp } = header
                  return { entries: mergeEntries(entries), block: number, hash, timestamp, finalBlock: newest.final }
                },
                transaction: (address, entry) =>
                  call<SwarmTransaction>('entryTx', { address, entry }, 'NotThere').catch((e: Error) => {
                    if (e.name !== 'NotThere') throw e
                    return undefined
                  }),
                headers: async (above, from, count) => {
                  const page = await call<HeadPage | null>('headSince', { above, from, count })
                  return page && { ...page, finalBlock: page.final }
                },
                transactions: async (address, { number, hash }) => {
                  const { header, txs } = await call<HeadTransactions>('headTxs', { address, number, hash })
                  blockTime.note(header.number, header.timestamp)
                  return txs.map((tx) => ({ header, tx }))
                },
              },
            },
            owners: {
              find: async (address, from = 0) => {
                const args = { address, from, limit: MAX_CLAIMS }
                const { entries, kinds, block, timestamp, next } = await callHere<ControlClaims>('controlled', args)
                // Else that it names none would look like there being none
                if (!kinds.some(({ kind }) => kind === SAFE_OWNER)) throw new Error('the index does not cover Safes')
                const safes = entries
                  .filter(({ kind }) => kind === SAFE_OWNER)
                  .map(({ contract }) => getAddress(contract))
                return { block, timestamp, safes, next }
              },
              check: async (address, contract) => {
                const found = await callHere<ControlCheck | null>('ownsSafe', { address, contract })
                if (!found) throw new Error('this node does not have the state of Ethereum mainnet')
                const { block } = found
                if (found.result === 'refuted' && found.reason !== 'notListed') return { block, result: 'notOwner' }
                if (found.result === 'refuted') return { block, result: 'notKnown' }
                if (found.result === 'unproven') {
                  return { block, result: 'unknown', reason: await addBlockTimes(found.error, blockTime) }
                }
                if (found.result !== 'controls') throw new Error('this node has only a part of the state')
                const { threshold, owners, version, codeHash } = found
                if (!SAFE_PROXY_CODES.includes(codeHash.toLowerCase())) return { block, result: 'otherCode' }
                return { block, result: 'owner', threshold: Number(threshold), owners: Number(owners), version }
              },
            },
            blockTime,
            ens: async (lookup) => {
              // A name shown next to an address is the snapshot's, with its day: at a newer block it costs a hundred
              // times as many reads
              const found = await callHere<EnsAnswer | null>('ensName', { ...lookup, atBase: true })
              return (found?.status === 'done' && found.name) || undefined
            },
            ensAddress: async (name) => {
              const found = await callHere<EnsAnswer | null>('ensAddress', { name })
              if (!found?.status) {
                throw Object.assign(new Error('this node does not have the state for it'), { name: NO_ANSWER })
              }
              if (found.status !== 'done') {
                const isOffchain = found.status === 'offchain'
                const text = isOffchain ? 'it is kept on a web server, which cannot be verified' : found.reason
                throw Object.assign(new Error(text ?? 'it cannot be read'), { name: NO_ANSWER })
              }
              return { address: found.address ?? null, block: found.block, timestamp: found.timestamp }
            },
            close: () => calls.close(),
            expires,
          }
        }
        calls.setPatient(wasFreedom)
        return createConnection(start)
      } catch (e) {
        if (signal.aborted) throw e
        // Neither can another node help
        if ((e as Error).name === 'Stale') throw new ExpiredError(expires, (e as Error).message)
        if (calls.dead) throw calls.dead
        if (node.kind === 'freedom') stopFreedom()
        debug?.note(`${name} cannot be used: ${(e as Error).message}`, 'warn')
        failures.push(`${name}: ${(e as Error).message}`)
      }
    }
  } catch (e) {
    stopFreedom()
    calls.close()
    throw e
  }

  calls.close()
  throw new Error(failures.join('; '))
}
