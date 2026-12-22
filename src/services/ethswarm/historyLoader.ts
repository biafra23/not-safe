import type { SafeTransactionData } from '@safe-global/safe-core-sdk-types'
import type { SwarmBase, SwarmEntry, SwarmHistorySource, SwarmPlace, SwarmReach, SwarmTransaction } from './client'
import { type Activity, readActivity, ROLE } from './activity'
import { type Confirmation, findLaterNonce, findNonce, findSafeCalls, getConfirmations } from './history'

export type ExecutedCall = {
  /** Proved by the hash that the Safe logged. Undefined when the call was not found in the transaction */
  safeTx?: SafeTransactionData
  confirmations: Confirmation[]
}

export type HistoryItem = Activity & { call?: ExecutedCall }

export type HistoryState = {
  /** Newest first */
  items: HistoryItem[]
  isLoading: boolean
  /** Of the last read. What was read before is kept */
  error?: Error
  /** There is more to load */
  hasMore: boolean
  /** Nothing before this block has been looked at yet, or there is no more on Swarm */
  fromBlock?: number
  /** Of that block, in seconds, where it is known */
  fromTime?: number
  /** The blocks and the index the node has. Undefined until it is known */
  reach?: SwarmReach
  /** Places the index names whose blocks the node does not have, newest first */
  missing: SwarmPlace[]
  /** Executions before the oldest listed one */
  olderCount?: number
  /** Executions after the state block */
  newerCount: number
}

type HistorySafe = { address: string; version: string; chainId: string; getNonce: () => Promise<number> }

/** Transactions of a page. The index names many that did nothing to the Safe, or that are its spam */
export const PAGE_SIZE = 20
const INDEX_PAGE = 250
/** `loadMore` goes on until it has added this many items, or has read this many pages */
const MIN_ITEMS = 10
const MAX_PAGES = 5
/** Blocks read at once: a reader has 16 requests at once for all it does, and a block takes about 5 */
const PARALLEL = 6
const RETRY_DELAYS = [1_000, 4_000]

const RELEVANT = ROLE.TO | ROLE.EMITTER | ROLE.TOPIC

/**
 * A Safe's history, newest first and page by page. The address index names the transactions, each is read with its
 * receipt from its verified block, and what it did to the Safe is in there. Items are added in order as they
 * arrive, and kept for as long as the loader is.
 */
export class HistoryLoader {
  private state: HistoryState = { items: [], isLoading: false, hasMore: true, missing: [], newerCount: 0 }
  private newerCount = 0
  private readonly listeners = new Set<() => void>()
  private queue: SwarmEntry[] = []
  private before: SwarmPlace | null = null
  private isIndexRead = false
  private indexFirst?: number
  private blocksFirst = 0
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

  /** The next page. Also what to call again after an error: it goes on where it stopped */
  readonly loadMore = async () => {
    if (this.state.isLoading || !this.state.hasMore) return
    this.set({ isLoading: true, error: undefined })
    const count = this.state.items.length
    try {
      if (!this.state.reach) this.readReach()
      this.safeNonce ??= await this.retry(this.safe.getNonce)
      for (let page = 0; page < MAX_PAGES && this.state.items.length < count + MIN_ITEMS; page++) {
        await this.fillQueue()
        if (!this.queue.length) break
        await this.readTransactions(this.queue.slice(0, PAGE_SIZE))
      }

      const hasMore = this.queue.length > 0 || !this.isIndexRead
      const end = !hasMore && this.getStart(this.indexFirst ?? 0)
      this.set({ isLoading: false, hasMore, ...end })
    } catch (e) {
      this.set({ isLoading: false, error: e as Error })
    }
  }

  /** Only saves reads, and tells the user how far back the blocks go: not knowing it is no failure */
  private readReach() {
    this.source.reach().then(
      (reach) => this.set({ reach }),
      () => {},
    )
  }

  private isOnNode({ block, state }: SwarmEntry) {
    if (state === 'outside') return false
    return (
      this.state.reach?.blocks.some(({ first, last }) => block >= first && (last === null || block <= last)) ?? true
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
      // No retry brings a missing block, and what does not verify is no mishap
      if (attempt >= RETRY_DELAYS.length || name === 'Missing' || name === 'VerifyError') throw e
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
    // Those after the verified blocks are for the next visit
    this.queue.push(
      ...page.entries.filter(({ roles, slot, state }) => roles & RELEVANT && slot > 0 && state !== 'above'),
    )
    const last = page.entries[page.entries.length - 1]
    if (last) this.before = { block: last.block, slot: last.slot }
    this.isIndexRead = !page.more || !last
  }

  private async readTransactions(entries: SwarmEntry[]) {
    const results = new Map<SwarmEntry, SwarmTransaction | null>()
    let next = 0
    let failure: unknown

    const work = async () => {
      while (next < entries.length && !failure) {
        const entry = entries[next++]
        try {
          const isOnNode = this.isOnNode(entry)
          results.set(entry, isOnNode ? await this.retry(() => this.source.transaction(entry)) : null)
        } catch (e) {
          if ((e as Error).name === 'Missing') results.set(entry, null)
          else failure ??= e
        }
        this.takeResults(results)
      }
    }
    await Promise.all(Array.from({ length: PARALLEL }, work))
    if (failure) throw failure
  }

  /** Adds what has arrived up to the first that has not, as the nonces are counted from one to the next */
  private takeResults(results: Map<SwarmEntry, SwarmTransaction | null>) {
    const items: HistoryItem[] = []
    const missing: SwarmPlace[] = []
    let start: Pick<HistoryState, 'fromBlock' | 'fromTime' | 'olderCount'> | undefined

    while (this.queue.length && results.has(this.queue[0])) {
      const entry = this.queue.shift()!
      const transaction = results.get(entry)
      if (transaction) {
        items.push(...readActivity(this.safe.address, transaction).map((activity) => this.proveCall(activity)))
      } else {
        missing.push({ block: entry.block, slot: entry.slot })
      }
      start = this.getStart(entry.block, transaction?.header.timestamp)
    }
    if (!start) return

    this.set({
      items: this.state.items.concat(items),
      missing: this.state.missing.concat(missing),
      ...start,
      newerCount: this.newerCount,
    })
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
    const fromBlock = Math.max(block, this.getReadableFrom())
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

    const { block, input, safeTxHash } = activity
    const nonce = this.safeNonce ?? 0
    const isNewer = block > this.base.block
    // The newest one at the state block used the nonce before the Safe's nonce there
    if (!isNewer && this.expectedNonce === undefined) this.expectedNonce = nonce - 1

    let call: ExecutedCall = { confirmations: [] }
    for (const { tx, signatures } of findSafeCalls(input)) {
      const found = this.findNonce(tx, safeTxHash, nonce)
      if (found === undefined) continue
      call = { safeTx: { ...tx, nonce: found }, confirmations: getConfirmations(safeTxHash, signatures) }
      break
    }

    const found = call.safeTx?.nonce ?? this.expectedNonce
    if (found !== undefined) {
      if (isNewer) this.newerCount = Math.max(this.newerCount, found + 1 - nonce)
      this.expectedNonce = found - 1
    } else {
      this.newerCount++
    }
    return { ...activity, call }
  }

  private findNonce(tx: Omit<SafeTransactionData, 'nonce'>, safeTxHash: string, safeNonce: number) {
    const { expectedNonce } = this
    // A Safe that was upgraded since hashed without the chain id before
    for (const version of [this.safe.version, '1.1.1']) {
      const safe = { ...this.safe, version }
      const found =
        expectedNonce === undefined
          ? findLaterNonce(safe, tx, safeTxHash, safeNonce)
          : findNonce(safe, tx, safeTxHash, expectedNonce)
      if (found !== undefined) return found
    }
  }
}
