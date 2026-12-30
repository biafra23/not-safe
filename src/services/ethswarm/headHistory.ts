import { ROLE } from './activity'
import { EXECUTION_FAILURE, EXECUTION_SUCCESS } from './history'
import { sameAddress } from '@/utils/addresses'
import type { SwarmEntry, SwarmHeader, SwarmHeadSource, SwarmTransaction } from './client'

/** A transaction in a block that the index of final blocks does not have yet */
export type HeadRead = { entry: SwarmEntry; transaction: SwarmTransaction }

/** What was looked at above the index of final blocks. All from `from` to `block` was */
export type HeadRange = {
  block: number
  timestamp: number
  from: number
  /** Nothing is between it and the index */
  isComplete: boolean
  /** The newest block that the chain cannot drop any more */
  finalBlock: number
  /**
   * Who names the transactions. The publisher's index of these blocks leaves out those that reach the Safe only through
   * another contract. Without it every block is read
   */
  by: 'index' | 'blocks'
  /** The blocks that could not be read, or not each transaction that the index names there. Undefined if there are none */
  unread?: number[]
}

/** `hashes`: of all blocks that were read, and of the one before them. An index has only that of its newest */
export type HeadResult = {
  reads: HeadRead[]
  range: HeadRange
  hashes?: Map<number, string>
  /** Some of `reads` could not be checked, and count as final only up to `finalBlock` */
  isUnchecked?: boolean
}

/** Up to where the index of final blocks goes */
export type HeadStart = { block: number; hash: string }

export type HeadOptions = {
  above: HeadStart
  /** Also where the publisher has no index of these blocks: then each of them is read, 5 reads and 0.12 MB or so */
  isScan: boolean
  /** The hash of a Safe's transaction: blocks are read only until it is found */
  until?: string
  /** But at least down to this one, so that nothing is left out between them and what was found earlier */
  untilBlock?: number
  isStopped: () => boolean
  /** With what a scan has found so far, and of how many blocks */
  onPart?: (part: HeadResult, total: number) => void
}

const HEADERS_MISSING = 'the node did not return the headers of all newer blocks'

/** Headers read at once */
const HEADERS = 16
/** Blocks read at once, each with about 5 requests */
const PARALLEL = 4
/** Once the publisher's index was not there, it is not asked for again for this long, in ms */
export const _INDEX_RETRY_DELAY = 10 * 60_000
/** For the index, before the first block is read, in ms: it takes a second, but up to 10 while the page loads */
export const INDEX_WAIT = 10_000
/** And once each block was read but some could not be */
const INDEX_LATE_WAIT = 3_000
/** As the final index: what only mentions the Safe elsewhere did nothing to it */
const RELEVANT = ROLE.TO | ROLE.EMITTER | ROLE.TOPIC
/** The final index ends where a group of blocks does. Else it is behind the blocks, and this index has nothing to go on from */
const GROUP = 64
/** The names of errors where there is no index, or none that is of use here. Others can be gone with the next try */
const NO_INDEX = ['Missing', 'NoDataset', 'TooFarBehind', 'BelowHead', 'NotThere', 'FileTooLarge', 'VerifyError']

export const byNewest = (a: HeadRead, b: HeadRead) => b.entry.block - a.entry.block || b.entry.slot - a.entry.slot

const toUnread = (blocks: Iterable<number>): number[] | undefined => {
  const unread = Array.from(new Set(blocks))
  return unread.length ? unread : undefined
}

/** What `other` has of the blocks that `result` could not read, where the chain has the same block */
export const fillUnread = (result: HeadResult, other?: HeadResult): HeadResult => {
  const { reads, hashes, range } = result
  const more = (other?.reads ?? []).filter(
    ({ entry: { block, slot }, transaction }) =>
      range.unread?.includes(block) &&
      hashes?.get(block) === transaction.header.hash &&
      !reads.some(({ entry }) => entry.block === block && entry.slot === slot),
  )
  return more.length ? { ...result, reads: [...reads, ...more].sort(byNewest) } : result
}

/** Whether the transaction with this hash of a Safe was executed there */
export const isOf = ({ transaction: { tx } }: HeadRead, safeTxHash: string, safeAddress: string) =>
  tx.logs.some(
    ({ address, topics, data }) =>
      // Any contract can log the same, and an owner's approval of it has the hash as well
      sameAddress(address, safeAddress) &&
      (topics[0] === EXECUTION_SUCCESS || topics[0] === EXECUTION_FAILURE) &&
      (topics[1] === safeTxHash || data.startsWith(safeTxHash)),
  )

/**
 * What happened to a Safe in the newest blocks, which are not final yet, or too new for the index of the final ones. All
 * of it is looked for anew each time from the newest block down, as the chain can drop blocks. What was read of a block
 * is kept by its hash, and never changes.
 */
export class HeadHistory {
  private readonly found = new Map<string, HeadRead[]>()
  private indexFailedAt?: number
  /** Since when it has not answered */
  private indexAskedAt?: number
  /** As far as `check` knows */
  finalBlock = 0
  /** Those of the newest blocks, as `check` read them last */
  headers?: Map<number, SwarmHeader>

  constructor(private readonly source: SwarmHeadSource, private readonly address: string) {}

  /** Undefined where it was stopped, or where only reading each block could tell and that was not asked for */
  async look(options: HeadOptions): Promise<HeadResult | undefined> {
    const { until, isScan } = options
    let isIndexUsed = false
    let indexed: HeadResult | undefined
    const index = this.readIndex(options.above).then(
      (result) => {
        // What it does not name can still be there, sent through another contract
        const isUsed =
          !!result &&
          !(isScan && result.range.unread) &&
          !(until && isScan && !result.reads.some((read) => isOf(read, until, this.address)))
        isIndexUsed = isUsed
        indexed = result
        return isUsed ? result : undefined
      },
      (error) => {
        // Each block says it as well, and more
        if (isScan) return undefined
        throw error
      },
    )
    if (!isScan) return index
    // The blocks are far more to read. But that there is none can take long to find out
    const wait = INDEX_WAIT - (this.indexAskedAt ? Date.now() - this.indexAskedAt : 0)
    const first = await Promise.race([index, new Promise<void>((resolve) => setTimeout(resolve, wait))])
    if (first || options.isStopped()) return first || undefined
    const isStopped = () => isIndexUsed || options.isStopped()
    const scan = this.scan({ ...options, isStopped }).catch(async (error) => {
      await index
      // Also if it does not name what is looked for: that is looked for again then
      if (indexed) return indexed
      throw error
    })
    let isScanned = false
    const scanned = scan.then(async (result) => {
      if (!result) return index
      if (!result.range.unread) return result
      // The index can have what these blocks do not say. It can also take long, or leave out what was found
      isScanned = true
      await Promise.race([index, new Promise((resolve) => setTimeout(resolve, INDEX_LATE_WAIT))])
      return fillUnread(result, indexed)
    })
    return Promise.race([index.then((result) => (result && !isScanned ? result : scanned)), scanned])
  }

  /**
   * Of what was found before in `reads`, that which is still in the chain. Reads headers only, down to all of these and to
   * the newest of the `known` hashes that the chain still has. `headers` has them then. Undefined where
   * the node answered with an older head than before, of what can be the same chain: that says nothing of what is newer
   */
  async check(
    reads: HeadRead[],
    above: HeadStart,
    known?: ReadonlyMap<number, string>,
  ): Promise<HeadRead[] | undefined> {
    const lowest = Math.min(...reads.map(({ entry }) => entry.block))
    // Down to the first that is still there, or to the end of them
    const lowestKnown = Math.min(...(known?.keys() ?? []))
    let isKnown = !known?.size
    let isCut = false
    let finalBlock = 0
    const hashes = new Set<string>()
    const headers = new Map<number, SwarmHeader>()
    let next: HeadStart | null = null
    do {
      const page = await this.source.headers(above, next, HEADERS)
      if (!page) throw new Error('no newer block is within reach')
      finalBlock = page.finalBlock
      page.headers.forEach((header) => {
        hashes.add(header.hash)
        headers.set(header.number, header)
        isKnown ||= known?.get(header.number) === header.hash
      })
      next = page.next
      // It ended before it got there, which says nothing of the blocks below
      const last = page.headers.at(-1)?.number ?? Infinity
      isCut = !next && !page.reaches && !isKnown && last > lowestKnown
      if (!next && !page.reaches && last > lowest) {
        throw new Error(HEADERS_MISSING)
      }
    } while (next && (next.block >= lowest || (!isKnown && next.block >= lowestKnown)))
    const top = Math.max(...headers.keys())
    const isGone = ({ entry, transaction }: HeadRead) =>
      entry.block <= top && !hashes.has(transaction.header.hash ?? '')
    const isOlder = top < Math.max(...reads.map(({ entry }) => entry.block), ...(known?.keys() ?? []))
    const isSame = !known?.has(top) || known.get(top) === headers.get(top)?.hash
    if (isOlder && isSame && !reads.some(isGone)) return
    this.finalBlock = Math.max(this.finalBlock, finalBlock)
    // How much of the range is left can't be told then
    this.headers = isCut ? undefined : headers
    return reads.filter(({ transaction }) => hashes.has(transaction.header.hash ?? ''))
  }

  /** Undefined where there is none. Fails where that is not known */
  private async readIndex(above: HeadStart): Promise<HeadResult | undefined> {
    const isDue = !this.indexFailedAt || Date.now() - this.indexFailedAt > _INDEX_RETRY_DELAY
    if (!isDue || (above.block + 1) % GROUP) return
    this.indexAskedAt ??= Date.now()
    let page: Awaited<ReturnType<SwarmHeadSource['entries']>>
    try {
      page = await this.source.entries(this.address, above)
    } catch (e) {
      if (!NO_INDEX.includes((e as Error).name)) throw e
      this.indexFailedAt = Date.now()
      this.indexAskedAt = undefined
      return
    }
    this.indexAskedAt = undefined
    if (!page) return
    // One that can't be read says nothing of the index, nor of the others: it is read again with the next look
    const failed = new Set<number>()
    let error: unknown
    const entries = page.entries.filter(({ roles, slot }) => roles & RELEVANT && slot > 0)
    const found = await Promise.all(
      entries.map(async (entry) => {
        try {
          return await this.source.transaction(this.address, entry)
        } catch (e) {
          if (!NO_INDEX.includes((e as Error).name)) error ??= e
          failed.add(entry.block)
        }
      }),
    )
    if (error && !found.some(Boolean)) throw error
    // Its publisher can name one that its block does not have
    const reads = entries.flatMap((entry, i): HeadRead[] => {
      const transaction = found[i]
      return transaction ? [{ entry, transaction }] : []
    })
    const { block, hash, timestamp, finalBlock } = page
    const range = {
      block,
      timestamp,
      from: above.block + 1,
      isComplete: true,
      finalBlock,
      by: 'index',
      unread: toUnread(failed),
    } as const
    return { reads: reads.sort(byNewest), range, hashes: new Map([[block, hash]]) }
  }

  private async readBlock({ hash, number }: SwarmHeader): Promise<HeadRead[]> {
    const known = this.found.get(hash)
    if (known) return known
    const transactions = await this.source.transactions(this.address, { number, hash })
    const reads = transactions
      .map((transaction): HeadRead => {
        return {
          entry: { block: number, slot: (transaction.tx.index ?? 0) + 1, roles: 0, state: 'claim' },
          transaction,
        }
      })
      .sort(byNewest)
    this.found.set(hash, reads)
    return reads
  }

  private async scan({
    above,
    until,
    untilBlock = Infinity,
    isStopped,
    onPart,
  }: HeadOptions): Promise<HeadResult | undefined> {
    const reads: HeadRead[] = []
    const hashes = new Map<number, string>()
    const seen = new Set<string>()
    let readCount = 0
    const missing: number[] = []
    let top: SwarmHeader | undefined
    let next: HeadStart | null = null
    let page = await this.source.headers(above, null, HEADERS)
    if (!page) throw new Error('no newer block is within reach')
    for (;;) {
      const { headers, reaches, finalBlock }: NonNullable<typeof page> = page
      next = page.next
      top ??= headers[0]
      if (!top) {
        if (!reaches) throw new Error(HEADERS_MISSING)
        // Nothing is newer than the index
        return
      }
      const following: ReturnType<SwarmHeadSource['headers']> | null = next && this.source.headers(above, next, HEADERS)
      following?.catch(() => {})

      const results = new Map<string, HeadRead[]>()
      const readAll = async (left: SwarmHeader[]) => {
        const failed: SwarmHeader[] = []
        let error: unknown
        let i = 0
        const work = async () => {
          while (i < left.length && !isStopped()) {
            const header = left[i++]
            try {
              results.set(header.hash, await this.readBlock(header))
            } catch (e) {
              failed.push(header)
              error = e
            }
          }
        }
        await Promise.all(Array.from({ length: PARALLEL }, work))
        return { failed, error }
      }
      // One block that can't be read does not stand in the way of the others
      const { failed } = await readAll(headers)
      const { failed: unread, error } = failed.length ? await readAll(failed) : { failed, error: undefined }
      if (isStopped()) return
      readCount += results.size
      if (unread.length && !readCount) throw error
      missing.push(...unread.map(({ number }) => number))

      headers.forEach(({ hash, number, parentHash }) => {
        hashes.set(number, hash)
        hashes.set(number - 1, parentHash)
        seen.add(hash)
        reads.push(...(results.get(hash) ?? []))
      })
      const from = headers.at(-1)?.number ?? above.block + 1
      const isFound = !!until && from <= untilBlock + 1 && reads.some((read) => isOf(read, until, this.address))
      const range = {
        block: top.number,
        timestamp: top.timestamp,
        from,
        finalBlock,
        by: 'blocks',
        unread: toUnread(missing),
      } as const
      const part = { reads: [...reads], hashes: new Map(hashes), range: { ...range, isComplete: reaches } }
      if (reaches || isFound) {
        // Those of dropped blocks, and of what is in the final index by now
        if (reaches) this.found.forEach((_, hash) => seen.has(hash) || this.found.delete(hash))
        return part
      }
      onPart?.(part, top.number - above.block)
      page = following ? await following : null
      if (!page || (!page.headers.length && !page.reaches)) throw new Error(HEADERS_MISSING)
    }
  }
}
