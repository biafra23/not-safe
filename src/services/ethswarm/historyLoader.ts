import type { SafeTransactionData } from '@safe-global/safe-core-sdk-types'
import {
  addGaps,
  getNewestPlace,
  readNewerEntries,
  type IndexGap,
  type SwarmBase,
  type SwarmEntry,
  type SwarmHeader,
  type SwarmHistorySource,
  type SwarmPlace,
  type SwarmReach,
  type SwarmTransaction,
} from './client'
import { type Activity, readActivity, ROLE } from './activity'
import {
  type Confirmation,
  FIRST_NONCE_SEARCH,
  findLaterNonce,
  findNonce,
  findSafeCalls,
  getConfirmations,
  NONCE_SEARCH,
  type SafeCall,
} from './history'
import {
  INDEX_WAIT,
  byNewest,
  fillUnread,
  HeadHistory,
  type HeadOptions,
  type HeadRange,
  type HeadRead,
  type HeadResult,
  isOf,
} from './headHistory'

export type ExecutedCall = {
  /** Proved by the hash that the Safe logged. Undefined when the call was not found in the transaction */
  safeTx?: SafeTransactionData
  /** Undefined when nothing proves them: whoever sent the transaction can have put others there */
  confirmations?: Confirmation[]
}

export type HistoryItem = Activity & { call?: ExecutedCall }

/** The Safe's nonce after `items`. A failed execution uses its nonce up too */
export const getNextNonce = (items: HistoryItem[], nonceBefore: number): number =>
  items.reduce(
    (next, item) => (item.kind === 'execution' ? Math.max(next, (item.call?.safeTx?.nonce ?? -1) + 1) : next),
    nonceBefore,
  )

/**
 * A transaction that only the index names, as its block could not be read: nothing about it is verified. `mayAppear`:
 * the app knows a source of its block, which the node does not have, or not yet.
 */
export type MissingPlace = SwarmPlace & Pick<SwarmEntry, 'roles'> & { mayAppear: boolean }

export type HistoryState = {
  /** Newest first */
  items: HistoryItem[]
  isLoading: boolean
  /** Of the last read. What was read before is kept */
  error?: Error
  /** There is more to load */
  hasMore: boolean
  /** From this block on all that was looked at could be read: the blocks before it have gaps, or are not on Swarm */
  fromBlock?: number
  /** Of that block, in seconds, where it is known */
  fromTime?: number
  /** The blocks and the index the node has. Undefined until it is known */
  reach?: SwarmReach
  /** Where the index starts, once all of it was read */
  indexFirst?: number
  /** Newest first */
  missing: MissingPlace[]
  /** Blocks that the index does not cover, as far as it was read: nothing of them is listed. Newest first */
  gaps: IndexGap[]
  /** Blocks of older parts of the index that the node did not return, as of the last read */
  unread?: IndexGap
  /** Executions before the oldest listed one */
  olderCount?: number
  /** Some of `olderCount` can be later than the end of the index, as the Safe's nonce is of a newer block */
  isOlderUnsure?: boolean
  /** The end of the index when it was read last: nothing later is listed */
  upTo?: { block: number; timestamp: number }
  /** Executions after the end of the index, up to the state block. Undefined where that is not known */
  unlistedCount?: number
  /** Executions after the state block */
  newerCount: number
  /** The first page was read */
  hasFirstPage?: boolean
  /** Events of the Safe that have not the standard form, so that they cannot be listed */
  unreadableCount: number
  /** What was looked at after the end of the index: those listed from there are not final yet, or too new for it */
  head?: HeadRange
  /** While the blocks after the index are read: how many of how many. Without numbers while it is found out how */
  headLoading?: { done?: number; total?: number }
  /** Of the last look at these blocks. What was found before is kept */
  headError?: Error
  /** The publisher's index of these blocks named what is listed of them, and could not say what is newer */
  isHeadLate?: boolean
  /** The hashes of transactions that were looked for in all of these blocks, without finding them */
  notFound?: string[]
}

/** `transaction` is null when its block could not be read */
type Read = { entry: SwarmEntry; transaction: SwarmTransaction | null }

type HistorySafe = { address: string; version: string; chainId: string; getNonce: () => Promise<number> }

/**
 * Why the newest blocks are looked at, from the least to the most. `check`: whether what was found is still in the chain.
 * `index`: only if their publisher has an index of them. `find`: until this transaction is found. `all`: also by reading
 * each block
 */
export type HeadWish = { kind: 'check' | 'index' | 'all' } | { kind: 'find'; safeTxHash: string; nonce?: number }
const WISHES: Array<HeadWish['kind']> = ['check', 'index', 'find', 'all']

const isSameRead = (a: HeadRead, b: HeadRead) =>
  a.entry.slot === b.entry.slot && a.transaction.header.hash === b.transaction.header.hash

const joinUnread = (newer: HeadRange, older: HeadRange) => {
  const unread = [...(newer.unread ?? []), ...(older.unread ?? []).filter((block) => block < newer.from)]
  return unread.length ? unread : undefined
}

/** Whether the node answered with an older head than that of `older`, of what can be the same chain */
const isBehind = ({ hashes, range: { block } }: HeadResult, older?: HeadResult): boolean => {
  const known = older?.hashes?.get(block)
  return !!older && block < older.range.block && (!known || known === hashes?.get(block))
}

const addReads = (reads: HeadRead[], more: HeadRead[]) =>
  [...reads, ...more.filter((read) => !reads.some((other) => isSameRead(read, other)))].sort(byNewest)

const isSameChain = (a: HeadResult, { range: { block }, hashes }: HeadResult) =>
  !!hashes?.has(block) && a.hashes?.get(block) === hashes.get(block)

/** `older` with what an answer with an older head of the same chain has besides, which can also go further down */
const addBehind = (behind: HeadResult, older: HeadResult): HeadResult => {
  const { range } = behind
  // What it has read can have been unread before
  const wasRead = (block: number) =>
    range.by === 'blocks' && block <= range.block && block >= range.from && !range.unread?.includes(block)
  const left = (older.range.unread ?? []).filter((block) => !wasRead(block))
  const kept = { ...older.range, unread: left.length ? left : undefined }
  const isFurther = !older.range.isComplete && (range.isComplete || range.from < older.range.from)
  const reads = addReads(older.reads, behind.reads)
  const isNew = reads.length > older.reads.length || left.length < (older.range.unread?.length ?? 0)
  if (!isFurther && !isNew) return older
  const by = range.by === 'index' || older.range.by === 'index' ? 'index' : 'blocks'
  return {
    ...older,
    reads,
    hashes: new Map([...behind.hashes!, ...older.hashes!]),
    range: isFurther
      ? {
          ...kept,
          from: Math.min(range.from, older.range.from),
          isComplete: range.isComplete,
          by,
          unread: joinUnread(kept, range),
        }
      : kept,
  }
}

/** What `newer` found, and below it what `older` had, where `newer` ended early and nothing is between them */
const joinHeads = (looked: HeadResult, older: HeadResult): HeadResult => {
  const newer = fillUnread(looked, older)
  const { from, isComplete } = newer.range
  if (isComplete || older.range.from >= from || older.range.block < from - 1) return newer
  // The chain can have dropped the blocks that were read then
  const hash = newer.hashes?.get(from - 1)
  if (!hash || older.hashes?.get(from - 1) !== hash) return newer
  const reads = [...newer.reads, ...older.reads.filter(({ entry }) => entry.block < from)]
  const hashes = new Map([...older.hashes, ...newer.hashes!])
  // Also `by`: where an index named the older ones, some can be left out
  const { isUnchecked } = older
  const finalBlock = isUnchecked ? Math.min(newer.range.finalBlock, older.range.finalBlock) : newer.range.finalBlock
  const { from: olderFrom, isComplete: isOlderComplete, by } = older.range
  const unread = joinUnread(newer.range, older.range)
  const range = { ...newer.range, finalBlock, from: olderFrom, isComplete: isOlderComplete, by, unread }
  return { reads, hashes, range, isUnchecked }
}

/**
 * What is left of the range where the chain dropped its newest blocks: up to the newest that it still has, as all before
 * that are the same then. `left`: the reads that are in the chain. Undefined if it is not known to have any of them
 */
const cutRange = (
  { range, hashes }: HeadResult,
  left: HeadRead[],
  above: number,
  headers?: Map<number, SwarmHeader>,
): Pick<HeadResult, 'range' | 'hashes'> | undefined => {
  const known = hashes?.get(range.block)
  if (!headers || !known) return { range, hashes }
  const numbers = Array.from(headers.keys())
  // The index of final blocks can have gone past it
  if (range.block <= above || headers.get(range.block)?.hash === known) return { range, hashes }

  const listed = new Set(left.map(({ entry }) => entry.block))
  const blocks = numbers.filter(
    (block) =>
      block < range.block &&
      block >= range.from &&
      (listed.has(block) || headers.get(block)?.hash === hashes?.get(block)),
  )
  const newest = headers.get(Math.max(...blocks))
  if (!newest) return
  const { number, hash, timestamp } = newest
  const unread = range.unread?.filter((block) => block <= number)
  return {
    range: { ...range, block: number, timestamp, unread: unread?.length ? unread : undefined },
    hashes: new Map(hashes).set(number, hash),
  }
}

/** Transactions of a page. The index names many that did nothing to the Safe, or that are its spam */
export const PAGE_SIZE = 20
const INDEX_PAGE = 250
/** `loadMore` goes on until it has added this many items and knows the used nonces, or has read this many pages */
const MIN_ITEMS = 10
const MAX_PAGES = 5
/** Blocks read at once: a reader has 16 requests at once for all it does, and a block takes about 5 */
const PARALLEL = 6
const RETRY_DELAYS = [1_000, 4_000]
/** Of the calls in a transaction, how many are tried with every nonce that the first listed execution may have */
const MAX_WIDE_SEARCHES = 3
/** Far more executions than the busiest Safes have between the end of the index and the state block */
const MAX_UNLISTED = 1_000

const RELEVANT = ROLE.TO | ROLE.EMITTER | ROLE.TOPIC

/**
 * A Safe's history, newest first and page by page. The address index names the transactions, each is read with its
 * receipt from its verified block, and what it did to the Safe is in there. Items are added in order as they
 * arrive, and kept for as long as the loader is.
 */
export class HistoryLoader {
  private state: HistoryState = {
    items: [],
    isLoading: false,
    hasMore: true,
    missing: [],
    gaps: [],
    newerCount: 0,
    unreadableCount: 0,
  }
  private newerCount = 0
  /** Listed ones before the first whose nonce is known, where some up to the state block are not listed */
  private unprovedCount = 0
  /** Listed executions up to the state block */
  private executedCount = 0
  /** The execution before was named by the index of the newest blocks, which can leave some out */
  private isAfterIndexed = false
  /** The block of the execution that `unlistedCount` was counted down to */
  private countedDownTo?: number
  /** Below this block and above the end of the index nothing was looked at */
  private gapBelow?: number
  private readonly listeners = new Set<() => void>()
  private queue: SwarmEntry[] = []
  /** What was read, newest first */
  private reads: Read[] = []
  private readonly provedCalls = new Map<string, ExecutedCall>()
  /** Those that a wide search found no nonce for */
  private readonly unfoundCalls = new Set<string>()
  /** Of one page, or of one count of all: each takes a while */
  private wideSearches = 0
  private before: SwarmPlace | null = null
  /** The newest place in the index that was looked at */
  private newest?: SwarmPlace
  /** Asked for while something was read */
  private isUpdateLate = false
  private base: SwarmBase
  private isIndexRead = false
  private indexFirst?: number
  private blocksFirst = 0
  private isLastPageEmpty = false
  /** The last `readReach` */
  private reaching?: Promise<void>
  private readonly headHistory?: HeadHistory
  private head?: HeadResult
  /** The one that `items` have */
  private listedHead?: HeadResult
  /** Of the look at the newest blocks that runs. Another number stops it */
  private headRun = 0
  private runningHead?: HeadWish
  /** The transaction that was sent and is not found yet. Other looks may take the place of the one for it */
  private wantedHead?: Extract<HeadWish, { kind: 'find' }>
  private safeNonce?: number
  /** Of the next older execution, once one was proved or is at the state block */
  private expectedNonce?: number

  constructor(
    private readonly source: SwarmHistorySource,
    /** The block that the nonce is of by now */
    private readonly getBase: () => SwarmBase,
    private readonly safe: HistorySafe,
  ) {
    this.base = getBase()
    if (source.head) this.headHistory = new HeadHistory(source.head, safe.address)
  }

  readonly getState = () => this.state

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  readonly loadFirst = () => {
    if (this.state.fromBlock === undefined && !this.state.error) this.loadMore()
  }

  /**
   * Whether enough is loaded to tell which nonces are used up by now: an execution that is proved, as all before it
   * are, or all that is newer than the state block.
   */
  readonly knowsUsedNonces = () => {
    const { items, hasMore } = this.state
    const oldest = this.reads[this.reads.length - 1]
    return (
      !hasMore ||
      (!!oldest && oldest.entry.block <= this.base.block) ||
      items.some((item) => item.kind === 'execution' && !!item.call?.safeTx)
    )
  }

  /** The next page. Also what to call again after an error: it goes on where it stopped */
  readonly loadMore = async () => {
    if (this.state.isLoading || !this.state.hasMore) return
    this.set({ isLoading: true, error: undefined })
    const getCount = () => this.state.items.length + this.state.missing.length
    const count = getCount()
    try {
      if (!this.state.reach) this.reaching = this.readReach()
      // Again after a failure, as the index can go further by then
      if (this.safeNonce === undefined || !this.newest) {
        const { base, safeNonce } = await this.readNonce()
        this.safeNonce = safeNonce
        this.setBase(base)
      }
      const isEnough = () => getCount() >= count + MIN_ITEMS && this.knowsUsedNonces()
      for (let page = 0; page < MAX_PAGES && !isEnough(); page++) {
        this.wideSearches = 0
        await this.fillQueue()
        if (!this.queue.length) {
          if (await this.isAtEnd()) break
          continue
        }
        await this.readTransactions(this.queue.slice(0, PAGE_SIZE))
      }

      const hasMore = this.queue.length > 0 || !(await this.isAtEnd())
      const end = !hasMore && { ...this.getStart(this.indexFirst ?? 0), indexFirst: this.indexFirst }
      this.set({ isLoading: false, hasFirstPage: true, hasMore, ...end })
    } catch (e) {
      this.set({ isLoading: false, error: e as Error })
    }
    this.listHead()
    if (this.isUpdateLate) await this.update()
  }

  /** With the block that it is of, which can be a newer one once it is read */
  private async readNonce(): Promise<{ base: SwarmBase; safeNonce: number }> {
    const base = this.getBase()
    const safeNonce = await this.retry(this.safe.getNonce)
    return this.getBase().blockHash === base.blockHash ? { base, safeNonce } : this.readNonce()
  }

  private setBase(base: SwarmBase) {
    this.base = base
    this.state = { ...this.state, upTo: { block: base.lastBlock, timestamp: base.lastTimestamp } }
  }

  /** Adds what came to the index since, and counts from the Safe's nonce at the newer block */
  readonly update = async () => {
    this.isUpdateLate = this.state.isLoading
    // Without a first page there is nothing to add to: that one will have it all
    if (this.state.isLoading || !this.newest || this.safeNonce === undefined) return
    // Most of the time only the state is of a newer block, and nobody has to wait for that
    if (this.getBase().lastBlock === this.base.lastBlock) {
      const read = await this.readNonce().catch(() => undefined)
      if (!read) return
      this.isUpdateLate = this.state.isLoading
      if (this.state.isLoading) return
      if (read.base.lastBlock === this.base.lastBlock) {
        this.setBase(read.base)
        this.safeNonce = read.safeNonce
        this.countAgain()
        return this.set({})
      }
    }
    this.set({ isLoading: true })
    try {
      const { base, safeNonce } = await this.readNonce()
      const found = await readNewerEntries(
        (before) => this.retry(() => this.source.entries(this.safe.address, before, INDEX_PAGE)),
        this.newest,
      )
      const entries = found.filter(({ roles, slot }) => roles & RELEVANT && slot > 0)
      const newer: Read[] = entries.map((entry) => ({ entry, transaction: null }))
      await this.inParallel(newer, async (read) => {
        if (this.isOnNode(read.entry)) read.transaction = await this.readTransaction(read.entry)
      })
      this.setBase(base)
      this.safeNonce = safeNonce
      if (found.length) this.newest = found[0]
      this.reads = [...newer, ...this.reads]
      this.countAgain()
    } catch {
      // What is listed stays right, and this is asked for again with the next block
    }
    this.set({ isLoading: false })
    this.listHead()
    if (this.isUpdateLate) await this.update()
  }

  /** Reads again what could not be read, where the node may have the block by now */
  readonly loadMissing = async () => {
    if (this.state.isLoading) return
    this.set({ isLoading: true, error: undefined })
    let error: Error | undefined
    let reachError: Error | undefined
    // Without a new answer, what it had before is still worth a try
    await this.retry(() => this.source.reach(true)).then(
      (reach) => this.setReach(reach),
      (e) => {
        reachError = e
      },
    )
    try {
      const places = this.reads.filter(({ transaction, entry }) => !transaction && this.isOnNode(entry))
      await this.inParallel(places, async (place) => {
        place.transaction = await this.readTransaction(place.entry)
      })
    } catch (e) {
      error = e as Error
    }
    // It matters only for those that it may have by now
    if (this.reads.some(({ transaction, entry }) => !transaction && entry.state !== 'outside')) error ??= reachError
    this.countAgain()
    this.set({ isLoading: false, error })
    this.listHead()
    if (this.isUpdateLate) await this.update()
  }

  /**
   * Looks for what is not in the index of final blocks yet, from the newest block down. It does nothing while such a look
   * is on already, unless this one goes further.
   */
  readonly lookAtHead = async (wish: HeadWish) => {
    const { headHistory } = this
    if (!headHistory || !this.getBase().lastBlockHash) return
    if (wish.kind === 'find') this.wantedHead = wish
    if (wish.kind === 'check') this.wantedHead = undefined
    const running = this.runningHead?.kind
    // `check` says that what it looks for turned up elsewhere
    const isOver = running === 'find' && wish.kind === 'check'
    if (running && !isOver && WISHES.indexOf(running) >= WISHES.indexOf(wish.kind)) return

    const run = ++this.headRun
    const isStopped = () => run !== this.headRun
    this.runningHead = wish
    const isScan = wish.kind === 'find' || wish.kind === 'all'
    let isDone = false
    let isRead = false
    let lookedTo = 0
    const { block: stateBlock } = this.getBase()
    try {
      if (isScan) this.set({ headLoading: {}, headError: undefined })
      // Before the first answer it is not known whether there is an index, and so whether the user has to ask for more
      else if (wish.kind === 'index' && !this.head && !this.state.isHeadLate) {
        this.set({ headLoading: {} })
        // Nor does it have to be waited for
        setTimeout(() => !isStopped() && this.runningHead === wish && this.set({ headLoading: undefined }), INDEX_WAIT)
      }
      // Else what became final since would be in neither of the two
      if (this.getBase().lastBlock !== this.base.lastBlock) await this.update()
      const { base } = this
      const { lastBlock: block, lastBlockHash: hash } = base
      if (isStopped() || !hash) return
      const above = { block, hash }
      const onPart: HeadOptions['onPart'] = (result, total) => {
        if (isStopped()) return
        const part = fillUnread(result, this.head)
        this.set({ headLoading: { done: result.range.block - result.range.from + 1, total } })
        if (this.head && isBehind(result, this.head)) {
          return isSameChain(this.head, result) ? this.setHead(addBehind(result, this.head)) : undefined
        }
        const joined = this.head ? joinHeads(part, this.head) : part
        // What goes further down stays until this one meets it
        if (!this.head || joined !== part || part.range.from <= this.head.range.from) this.setHead(joined)
      }
      const until = wish.kind === 'find' ? wish.safeTxHash : undefined
      const options = {
        above,
        isScan,
        until,
        untilBlock: this.head?.range.block,
        isStopped,
        onPart,
      }
      const result = wish.kind === 'check' ? undefined : await headHistory.look(options)
      if (isStopped()) return
      // What is left to do for it does not need the answer to be checked
      isDone = wish.kind !== 'check'
      if (result) await this.mergeHead(headHistory, result, above, isStopped)
      else await this.checkHead(headHistory, above, isStopped)
      if (isStopped()) return
      if (wish.kind === 'check') return
      const sought = until ?? this.wantedHead?.safeTxHash
      // The newest state says that its nonce is used, which can be in a block after those that were read
      const state = this.getBase()
      const isMissing =
        sought &&
        !this.state.notFound?.includes(sought) &&
        result?.range.by === 'blocks' &&
        result.range.isComplete &&
        !result.range.unread &&
        !result.reads.some((read) => isOf(read, sought, this.safe.address)) &&
        // Else its nonce can have been used in a block that the chain dropped, and the transaction can still come
        (state.block <= block || result.hashes?.get(state.block) === state.blockHash)
      const notFound = isMissing ? [...(this.state.notFound ?? []), sought] : this.state.notFound
      this.set({ headError: undefined, isHeadLate: !result || !!result.range.unread, notFound })
      lookedTo = result?.range.block ?? 0
      isRead = true
    } catch (e) {
      if (isStopped()) return
      this.set({ headError: e as Error, isHeadLate: wish.kind !== 'check' || this.state.isHeadLate })
      const { lastBlock: block, lastBlockHash: hash } = this.base
      // What is listed can still be dropped by now, and the headers may well be there
      if (wish.kind !== 'check' && hash) await this.checkHead(headHistory, { block, hash }, isStopped).catch(() => {})
    } finally {
      if (!isStopped()) {
        this.endHead()
        // What was found is not listed while a page is read
        if (isRead && this.state.isLoading && this.listedHead !== this.head) this.set({ headLoading: {} })
        // An index can leave out the one that was sent, or a second one was sent meanwhile
        const { wantedHead: wanted } = this
        // Its nonce can have been used only while the blocks were read
        const isStateNewer = this.getBase().block > Math.max(stateBlock, lookedTo)
        const isLeft =
          wanted &&
          (isStateNewer || wish.kind !== 'find' || wish.safeTxHash !== wanted.safeTxHash) &&
          !this.state.notFound?.includes(wanted.safeTxHash) &&
          !this.head?.reads.some((read) => isOf(read, wanted.safeTxHash, this.safe.address)) &&
          // Another one can have used its nonce
          !this.state.items.some(
            (item) =>
              item.kind === 'execution' &&
              (item.safeTxHash === wanted.safeTxHash ||
                (wanted.nonce !== undefined && item.call?.safeTx?.nonce === wanted.nonce)),
          )
        if ((isDone || wish.kind === 'find') && isLeft) void this.lookAtHead(wanted)
      }
    }
  }

  /**
   * The index of these blocks leaves some out, which reading the blocks can have found before. And where only the newest
   * blocks were read now, it named what is below them
   */
  private async mergeHead(
    headHistory: HeadHistory,
    result: HeadResult,
    above: HeadOptions['above'],
    isStopped: () => boolean,
  ) {
    const older = this.head
    if (older && isBehind(result, older)) {
      const isSame = isSameChain(older, result)
      const more = result.reads.filter(
        (read) => read.entry.block >= older.range.from && !older.reads.some((other) => isSameRead(read, other)),
      )
      if (isSame) this.setHead(addBehind(result, older))
      else if (more.length) {
        // It is not known to be the same chain. Undefined: that can't be told now, and the next look can
        const found = await headHistory.check(more, above)
        if (isStopped()) return
        if (found?.length) this.setHead({ ...older, reads: addReads(older.reads, found) })
      }
      // What comes after it can be dropped. Without an answer, nothing changes until the next look
      return this.checkHead(headHistory, above, isStopped).catch(() => {})
    }
    const newer = fillUnread(result, older)
    const isIndex = newer.range.by === 'index'
    if (!older || (!isIndex && (older.range.by === 'blocks' || newer.range.isComplete))) {
      return this.setHead(older ? joinHeads(newer, older) : newer)
    }
    const hashes = new Map([...(older.hashes ?? []), ...(newer.hashes ?? [])])
    // Blocks that the chain has now in place of others are in neither of the two. What is listed of others can stay
    const { block } = older.range
    const isApart = !isIndex && newer.hashes?.get(block) !== older.hashes?.get(block)
    const others = older.reads.filter(
      (read) =>
        read.entry.block > above.block &&
        (isIndex || read.entry.block < newer.range.from) &&
        !newer.reads.some((other) => isSameRead(read, other)),
    )
    let { finalBlock } = newer.range
    let isUnchecked = false
    let left = others.length ? await headHistory.check(others, above).catch(() => undefined) : []
    if (!left) {
      // The next look checks them again. Until then nothing more of them counts as final
      finalBlock = Math.min(finalBlock, older.range.finalBlock)
      isUnchecked = true
      left = others
    }
    if (isStopped()) return
    const range = { ...newer.range, finalBlock }
    const reads = [...newer.reads, ...left].sort(byNewest)
    if (isIndex || isApart) return this.setHead({ ...newer, reads, range, isUnchecked })
    const { from, isComplete, by } = older.range
    const unread = joinUnread(range, older.range)
    this.setHead({ reads, hashes, isUnchecked, range: { ...range, from, isComplete, by, unread } })
  }

  /** Takes away what is listed and not in the chain any more */
  private async checkHead(headHistory: HeadHistory, above: HeadOptions['above'], isStopped: () => boolean) {
    const { head } = this
    if (!head) return
    const left = await headHistory.check(head.reads, above, head.hashes)
    // Another look that was stopped can have listed more meanwhile
    if (isStopped() || this.head !== head || !left) return
    const cut = cutRange(head, left, above.block, headHistory.headers)
    // The blocks that took the place of all of these were not looked at
    if (!cut) return this.setHead(undefined)
    const { range, hashes } = cut
    const finalBlock = Math.max(range.finalBlock, headHistory.finalBlock)
    if (
      left.length < head.reads.length ||
      range.unread?.some((block) => block <= above.block) ||
      range !== head.range ||
      finalBlock > head.range.finalBlock ||
      head.isUnchecked
    ) {
      this.setHead({ ...head, hashes, isUnchecked: false, reads: left, range: { ...range, finalBlock } })
    }
  }

  /** The history is closed. A transaction that was sent is still looked for, unless the Safe is closed as well */
  readonly stopHead = (isSafeClosed = false) => {
    if (isSafeClosed) this.wantedHead = undefined
    else if (this.runningHead?.kind === 'find' || this.runningHead?.kind === 'check') return
    this.headRun++
    this.endHead()
    if (this.wantedHead) void this.lookAtHead(this.wantedHead)
  }

  private endHead() {
    this.runningHead = undefined
    if (this.state.headLoading) this.set({ headLoading: undefined })
  }

  private setHead(head?: HeadResult) {
    this.head = head
    this.listHead()
  }

  /** What is loaded otherwise comes first, as the nonces are counted through all of it */
  private listHead() {
    if (this.state.isLoading) return
    if (this.state.headLoading && !this.runningHead) this.set({ headLoading: undefined })
    if (!this.newest || this.listedHead === this.head) return
    this.countAgain()
    this.set({})
  }

  /** Saves reads. A failure does not matter yet: `isAtEnd` asks again, and fails without an answer */
  private readReach() {
    return this.source.reach().then(
      (reach) => this.setReach(reach),
      () => {},
    )
  }

  private isOnNode({ block, state }: SwarmEntry) {
    if (state === 'outside') return false
    const { reach } = this.state
    if (!reach) return true
    return [...reach.blocks, ...(reach.unsure ?? [])].some(
      ({ first, last }) => block >= first && (last === null || block <= last),
    )
  }

  /** The answer can come after transactions were read, and where the history starts depends on it */
  private setReach(reach: SwarmReach) {
    this.state = { ...this.state, reach }
    const last = this.reads[this.reads.length - 1]
    this.set(
      last && this.state.hasMore ? this.getStart(last.entry.block, last.transaction?.header.timestamp) : { reach },
    )
  }

  private set(change: Partial<HistoryState>) {
    this.state = { ...this.state, ...change }
    this.listeners.forEach((listener) => listener())
  }

  private async retry<T>(read: () => Promise<T>, attempt = 0): Promise<T> {
    try {
      return await read()
    } catch (e) {
      const { name } = e as Error
      // What does not verify is no mishap. What is missing may be, but rarely
      const retries = name === 'VerifyError' ? 0 : name === 'Missing' ? 1 : RETRY_DELAYS.length
      if (attempt >= retries) throw e
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS[attempt]))
      return this.retry(read, attempt + 1)
    }
  }

  private async fillQueue() {
    while (this.queue.length < PAGE_SIZE && !this.isIndexRead) {
      try {
        await this.readIndex()
      } catch (e) {
        // First what it named before. It is asked again after that
        if (!this.queue.length) throw e
        return
      }
    }
  }

  private async readIndex() {
    const page = await this.retry(() => this.source.entries(this.safe.address, this.before, INDEX_PAGE))
    this.indexFirst = page.indexFirst
    this.blocksFirst = page.blocksFirst
    this.newest ??= getNewestPlace(page)
    this.set({ gaps: addGaps(this.state.gaps, page), unread: page.unread ?? undefined })
    // Those after the verified blocks are for the next visit
    this.queue.push(
      ...page.entries.filter(({ roles, slot, state }) => roles & RELEVANT && slot > 0 && state !== 'above'),
    )
    const last = page.entries[page.entries.length - 1]
    if (last) this.before = { block: last.block, slot: last.slot }

    this.isIndexRead = !page.more || !last
    this.isLastPageEmpty = !last
  }

  /**
   * Whether there is nothing left to read. What the node has decides that and where the history starts, both said for
   * good then, so this waits for it, and fails without it
   */
  private async isAtEnd(): Promise<boolean> {
    if (!this.isIndexRead) return false
    await this.reaching
    if (!this.state.reach) this.setReach(await this.retry(() => this.source.reach()))

    // An older part of the index that the node has could not be read now: the history does not end here
    const index = this.state.reach?.index ?? []
    const isCut = index.length > 1 && index[index.length - 1].first < (this.indexFirst ?? 0)
    if (!isCut) return true
    this.isIndexRead = false
    if (this.isLastPageEmpty) throw new Error('an older part of the address index could not be read from this node')
    return false
  }

  private async inParallel<T>(items: T[], run: (item: T) => Promise<void>) {
    let next = 0
    let failure: unknown

    const work = async () => {
      while (next < items.length && !failure) {
        try {
          await run(items[next++])
        } catch (e) {
          failure ??= e
        }
      }
    }
    await Promise.all(Array.from({ length: PARALLEL }, work))
    if (failure) throw failure
  }

  /** Null when the node does not have the block */
  private async readTransaction(entry: SwarmEntry): Promise<SwarmTransaction | null> {
    try {
      return await this.retry(() => this.source.transaction(entry))
    } catch (e) {
      if ((e as Error).name !== 'Missing') throw e
      // Every read fails like this while the newest block is not found, which this one needs too. Then it fails here
      await this.source.entries(this.safe.address, null, 1)
      return null
    }
  }

  private async readTransactions(entries: SwarmEntry[]) {
    const results = new Map<SwarmEntry, Read>()
    await this.inParallel(entries, async (entry) => {
      const transaction = this.isOnNode(entry) ? await this.readTransaction(entry) : null
      results.set(entry, { entry, transaction })
      this.takeResults(results)
    })
  }

  /** Adds what has arrived up to the first that has not, as the nonces are counted from one to the next */
  private takeResults(results: Map<SwarmEntry, Read>) {
    const arrived: Read[] = []
    for (const entry of this.queue) {
      const read = results.get(entry)
      if (!read) break
      arrived.push(read)
    }
    if (!arrived.length) return

    this.add(arrived)
    this.queue.splice(0, arrived.length)
    this.reads.push(...arrived)
  }

  private add(reads: Read[]) {
    let { unreadableCount } = this.state
    const activities = reads.flatMap(({ transaction }) =>
      transaction ? readActivity(this.safe.address, transaction, () => unreadableCount++) : [],
    )
    const items = activities.map((activity) => this.proveCall(activity))
    const missing = reads.flatMap(({ transaction, entry: { block, slot, roles, state } }) =>
      transaction ? [] : [{ block, slot, roles, mayAppear: state !== 'outside' }],
    )
    const { entry, transaction } = reads[reads.length - 1]
    const allItems = this.state.items.concat(items)
    const allMissing = this.state.missing.concat(missing)
    // One that is listed without details can be among those that were counted
    const { countedDownTo } = this
    const isCountUnsure = countedDownTo !== undefined && allMissing.some(({ block }) => block >= countedDownTo)
    this.state = {
      ...this.state,
      items: allItems,
      missing: allMissing,
      unlistedCount: isCountUnsure ? undefined : this.state.unlistedCount,
      newerCount: this.newerCount,
      unreadableCount,
    }
    this.set(this.getStart(entry.block, transaction?.header.timestamp))
  }

  /** The nonces are counted from the newest on, so what is found in between changes the counts after it */
  private countAgain() {
    const { unread } = this.head?.range ?? {}
    const left = unread?.filter((block) => block > this.base.lastBlock)
    if (this.head && left?.length !== unread?.length) {
      this.head = { ...this.head, range: { ...this.head.range, unread: left?.length ? left : undefined } }
    }
    // The index has the others by now. It can have been read a little after its end was, and go further then
    const lastIndexed = Math.max(this.base.lastBlock, this.reads[0]?.entry.block ?? 0)
    const headReads = (this.head?.reads ?? []).filter(({ entry }) => entry.block > lastIndexed)
    const reads = [...headReads, ...this.reads]
    const { listedHead } = this
    this.listedHead = this.head
    if (reads.length || listedHead) {
      this.wideSearches = 0
      this.expectedNonce = undefined
      this.newerCount = 0
      this.unprovedCount = 0
      this.executedCount = 0
      this.isAfterIndexed = false
      this.countedDownTo = undefined
      const range = headReads.length ? this.head?.range : undefined
      this.gapBelow = range?.isComplete ? undefined : range?.from
      this.state = {
        ...this.state,
        items: [],
        missing: [],
        unreadableCount: 0,
        unlistedCount: undefined,
        newerCount: 0,
      }
      if (reads.length) this.add(reads)
      this.passGap(this.base.lastBlock)
    }
    this.state = { ...this.state, head: this.head?.range }
    if (!this.state.hasMore) this.set(this.getStart(this.indexFirst ?? 0))
  }

  /** The first block that can be read without a gap up to the newest: the index can name older ones */
  private getReadableFrom() {
    const [newest, ...older] = this.state.reach?.blocks ?? []
    if (!newest) return this.blocksFirst
    return older.reduce(
      (first, range) => (range.last !== null && range.last >= first - 1 ? range.first : first),
      newest.first,
    )
  }

  /** What is known once all from `block` on has been looked at. `time` is that block's */
  private getStart(
    block: number,
    time?: number,
  ): Pick<HistoryState, 'fromBlock' | 'fromTime' | 'olderCount' | 'isOlderUnsure'> {
    // Also a block within what the node has can be missing
    const newestMissing = this.state.missing[0]
    const newestGap = this.state.gaps[0]
    const fromBlock = Math.max(
      block,
      this.getReadableFrom(),
      newestMissing ? newestMissing.block + 1 : 0,
      newestGap ? newestGap.last + 1 : 0,
    )
    const { expectedNonce } = this
    // Without an execution up to the state block, all that the Safe's nonce there counts are older
    const allOlder =
      fromBlock <= this.base.block && this.safeNonce !== undefined ? this.safeNonce - this.unprovedCount : undefined
    return {
      fromBlock,
      fromTime: fromBlock === block ? time : undefined,
      olderCount: expectedNonce === undefined ? allOlder : expectedNonce + 1,
      isOlderUnsure: expectedNonce === undefined && this.isPastIndex(),
    }
  }

  /** The state is of a newer block than the index goes up to: what was executed in between is in the nonce only */
  private isPastIndex() {
    return this.base.block > this.base.lastBlock
  }

  /** Any number of executions can be between the last one and `block`, if nothing of what is between them was looked at */
  private passGap(block: number) {
    if (this.gapBelow === undefined || block >= this.gapBelow) return
    this.gapBelow = undefined
    this.expectedNonce = undefined
    this.unprovedCount = this.executedCount
    this.state = { ...this.state, unlistedCount: undefined }
  }

  private proveCall(activity: Activity): HistoryItem {
    if (activity.kind !== 'execution') return activity
    this.passGap(activity.block)

    const { block } = activity
    const nonce = this.safeNonce ?? 0
    const isNewer = block > this.base.block
    if (!isNewer) this.executedCount++
    // The newest one at the state block used the nonce before the Safe's nonce there
    const isFirst = !isNewer && this.expectedNonce === undefined
    if (isFirst) this.expectedNonce = nonce - 1

    // This takes a while, and does not come to anything else at a later block
    const isWide =
      isFirst &&
      this.isPastIndex() &&
      this.wideSearches < MAX_WIDE_SEARCHES &&
      !this.provedCalls.has(activity.id) &&
      !this.unfoundCalls.has(activity.id) &&
      findSafeCalls(activity.input).length > 0
    if (isWide) this.wideSearches++
    const call = this.provedCalls.get(activity.id) ?? this.findCall(activity, nonce, isWide)
    if (call.safeTx) this.provedCalls.set(activity.id, call)
    else if (isWide) this.unfoundCalls.add(activity.id)
    if (isFirst && this.isPastIndex() && call.safeTx) {
      this.state = { ...this.state, unlistedCount: nonce - 1 - call.safeTx.nonce - this.unprovedCount }
      this.countedDownTo = block
    }

    // Any number can have come after it
    if (isFirst && this.isPastIndex() && !call.safeTx) {
      this.expectedNonce = undefined
      this.unprovedCount++
    }

    // The index of the newest blocks can have left out those in between, down to the first that the final one has
    const { expectedNonce } = this
    if (!isNewer && call.safeTx && expectedNonce !== undefined && this.isAfterIndexed && !isFirst) {
      // Those after the state block are in `newerCount`
      const count = Math.min(expectedNonce, nonce - 1) - call.safeTx.nonce
      if (count > 0) {
        this.state = { ...this.state, unlistedCount: (this.state.unlistedCount ?? 0) + count }
        this.countedDownTo = block
      }
    }
    const { range } = this.head ?? {}
    this.isAfterIndexed = block > this.base.lastBlock && (range?.by === 'index' || !!range?.unread)

    const found = call.safeTx?.nonce ?? this.expectedNonce
    if (found === undefined) {
      if (isNewer) this.newerCount++
    } else {
      if (isNewer) {
        // Those counted before the first known nonce came after it
        const uncounted = this.expectedNonce === undefined ? this.newerCount : 0
        this.newerCount = Math.max(this.newerCount, uncounted + found + 1 - nonce)
      }
      this.expectedNonce = found - 1
    }
    return { ...activity, call }
  }

  private findCall(
    { input, safeTxHash, isDirect }: Extract<Activity, { kind: 'execution' }>,
    safeNonce: number,
    /** Any number of executions can have come after it */
    isAnyOlder = false,
  ): ExecutedCall {
    const calls = findSafeCalls(input)
    const { expectedNonce } = this

    const find = (candidates: SafeCall[], findIn: (tx: SafeCall['tx']) => number | undefined) => {
      for (const { tx, signatures, isWhole } of candidates) {
        const nonce = findIn(tx)
        if (nonce === undefined) continue
        // The hash proves the call, but not the signatures: elsewhere in the data they may be anyone's
        const confirmations = isDirect && isWhole ? getConfirmations(safeTxHash, signatures) : undefined
        return { safeTx: { ...tx, nonce }, confirmations }
      }
    }

    if (expectedNonce !== undefined) {
      // A Safe that was upgraded since hashed without the chain id before
      const before = { ...this.safe, version: '1.1.1' }
      const findNear = (tx: SafeCall['tx']) =>
        findNonce(this.safe, tx, safeTxHash, expectedNonce) ?? findNonce(before, tx, safeTxHash, expectedNonce)
      const near = find(calls, findNear)
      if (near || !isAnyOlder) return near ?? {}
      const first = Math.max(0, safeNonce - MAX_UNLISTED)
      return (
        find(calls.slice(0, MAX_WIDE_SEARCHES), (tx) =>
          findLaterNonce(this.safe, tx, safeTxHash, first, safeNonce - first),
        ) ?? {}
      )
    }
    // Most are close, and the first call in the data is often not this Safe's: a wide search takes a while
    const findLater = (candidates: SafeCall[], count: number) =>
      find(candidates, (tx) => findLaterNonce(this.safe, tx, safeTxHash, safeNonce, count))
    return findLater(calls, NONCE_SEARCH) ?? findLater(calls.slice(0, MAX_WIDE_SEARCHES), FIRST_NONCE_SEARCH) ?? {}
  }
}
