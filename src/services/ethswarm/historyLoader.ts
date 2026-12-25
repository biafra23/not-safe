import type { SafeTransactionData } from '@safe-global/safe-core-sdk-types'
import {
  addGaps,
  type IndexGap,
  type SwarmBase,
  type SwarmEntry,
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
  /** Executions after the state block */
  newerCount: number
  /** Events of the Safe that have not the standard form, so that they cannot be listed */
  unreadableCount: number
}

/** `transaction` is null when its block could not be read */
type Read = { entry: SwarmEntry; transaction: SwarmTransaction | null }

type HistorySafe = { address: string; version: string; chainId: string; getNonce: () => Promise<number> }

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
  private readonly listeners = new Set<() => void>()
  private queue: SwarmEntry[] = []
  /** What was read, newest first */
  private reads: Read[] = []
  private readonly provedCalls = new Map<string, ExecutedCall>()
  private before: SwarmPlace | null = null
  private isIndexRead = false
  private indexFirst?: number
  private blocksFirst = 0
  private isLastPageEmpty = false
  /** The last `readReach` */
  private reaching?: Promise<void>
  private safeNonce?: number
  /** Of the next older execution, once one was proved or is at the state block */
  private expectedNonce?: number

  constructor(
    private readonly source: SwarmHistorySource,
    private readonly base: SwarmBase,
    private readonly safe: HistorySafe,
  ) {}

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
      this.safeNonce ??= await this.retry(this.safe.getNonce)
      const isEnough = () => getCount() >= count + MIN_ITEMS && this.knowsUsedNonces()
      for (let page = 0; page < MAX_PAGES && !isEnough(); page++) {
        await this.fillQueue()
        if (!this.queue.length) {
          if (await this.isAtEnd()) break
          continue
        }
        await this.readTransactions(this.queue.slice(0, PAGE_SIZE))
      }

      const hasMore = this.queue.length > 0 || !(await this.isAtEnd())
      const end = !hasMore && { ...this.getStart(this.indexFirst ?? 0), indexFirst: this.indexFirst }
      this.set({ isLoading: false, hasMore, ...end })
    } catch (e) {
      this.set({ isLoading: false, error: e as Error })
    }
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
    this.state = {
      ...this.state,
      items: this.state.items.concat(items),
      missing: this.state.missing.concat(missing),
      newerCount: this.newerCount,
      unreadableCount,
    }
    this.set(this.getStart(entry.block, transaction?.header.timestamp))
  }

  /** The nonces are counted from the newest on, so what is found in between changes the counts after it */
  private countAgain() {
    if (!this.reads.length) return
    this.expectedNonce = undefined
    this.newerCount = 0
    this.state = { ...this.state, items: [], missing: [], unreadableCount: 0 }
    this.add(this.reads)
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
  private getStart(block: number, time?: number): Pick<HistoryState, 'fromBlock' | 'fromTime' | 'olderCount'> {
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
    const allOlder = fromBlock <= this.base.block ? this.safeNonce : undefined
    return {
      fromBlock,
      fromTime: fromBlock === block ? time : undefined,
      olderCount: expectedNonce === undefined ? allOlder : expectedNonce + 1,
    }
  }

  private proveCall(activity: Activity): HistoryItem {
    if (activity.kind !== 'execution') return activity

    const { block } = activity
    const nonce = this.safeNonce ?? 0
    const isNewer = block > this.base.block
    // The newest one at the state block used the nonce before the Safe's nonce there
    if (!isNewer && this.expectedNonce === undefined) this.expectedNonce = nonce - 1

    const call = this.provedCalls.get(activity.id) ?? this.findCall(activity, nonce)
    if (call.safeTx) this.provedCalls.set(activity.id, call)

    const found = call.safeTx?.nonce ?? this.expectedNonce
    if (found === undefined) {
      this.newerCount++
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
      return find(calls, findNear) ?? {}
    }
    // Most are close, and the first call in the data is often not this Safe's: a wide search takes a while
    const findLater = (candidates: SafeCall[], count: number) =>
      find(candidates, (tx) => findLaterNonce(this.safe, tx, safeTxHash, safeNonce, count))
    return findLater(calls, NONCE_SEARCH) ?? findLater(calls.slice(0, MAX_WIDE_SEARCHES), FIRST_NONCE_SEARCH) ?? {}
  }
}
