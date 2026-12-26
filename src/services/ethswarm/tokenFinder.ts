import { ROLE } from './activity'
import {
  addGaps,
  getNewestPlace,
  readNewerEntries,
  type IndexGap,
  type SwarmBase,
  type SwarmEntry,
  type SwarmHistorySource,
  type SwarmPlace,
  type SwarmTransaction,
} from './client'
import { KNOWN_TOKENS } from './knownTokens'
import { FINAL_FOR_CALL, REVERTED, type SwarmReadError } from './reader'
import { CALLS, decodeAddress, decodeText, decodeUint } from './tokenCalls'
import { readNamingContracts, readTransfers, readUsedTokens, type TokenTransfer } from './tokenTransfers'

/**
 * Why a token is shown as an asset, or `unknown`: nothing says that it is more than spam. `lookalike` is unknown too,
 * and has the symbol or name of a well-known token.
 */
export type TokenTrust = 'known' | 'used' | 'unknown' | 'lookalike'

type Found = {
  /** Lower case */
  address: string
  symbol: string
  name: string
  trust: TokenTrust
  /** At the state block, as the contract answers */
  balance: bigint
  /**
   * What came in less what went out after the state block, by the transfers seen so far. Tokens whose balances change
   * without a transfer have another balance than the sum.
   */
  change: bigint
}

export type FoundToken = Found & { decimals: number }

/** One id of an NFT contract. `balance` is the number of copies, which only ERC-1155 has more than one of */
export type FoundNft = Found & { tokenId: bigint; type: 'erc721' | 'erc1155' }

export type TokenFinderState = {
  tokens: FoundToken[]
  nfts: FoundNft[]
  /** NFT contracts with more ids than are looked at */
  cutCollections: string[]
  isLoading: boolean
  /** Of the last read. What was found before is kept, and `findMore` goes on where it stopped */
  error?: Error
  /** Transactions looked at, of those that the index names so far */
  checked: number
  total: number
  /** The whole index was read, so `total` is all there is on Swarm */
  isIndexRead: boolean
  /** The node does not have the blocks of these */
  missing: number
  /** Transactions that could not be read. They count as not looked at, and `findMore` tries them again at the end */
  failed: number
  /** Why the last of them could not be read */
  failure?: string
  /** Every transaction after the state block was looked at, so every `change` is whole */
  isChangeWhole: boolean
  /**
   * Well-known tokens that the Safe had none of at the snapshot and that no transaction read since names, so that they
   * were not asked for. The Safe can have got them all the same, as the index may leave one out. `askAll` asks
   */
  unasked: number
  /** Whether a transaction since the snapshot is known that the node lacks or that was not looked at */
  isSinceCut: boolean
  /**
   * Contracts with a log about the Safe that is no transfer, from the snapshot to the state block. A balance there may
   * have changed
   */
  named: string[]
  /** Contracts that the node could not answer for, at least in part. `findMore` asks again */
  unread: string[]
  /** Contracts that the Safe may have something of, but that gave no usable answer. They will not at this block */
  unlisted: Array<{ address: string; isNft: boolean }>
  /** The first block from which on the index covers all, as far as it was read */
  firstBlock?: number
}

type Source = {
  /** The block that `call` answers for by now */
  getBase: () => SwarmBase
  /** The block that the balance of a token is of: an older one where it could not be read again */
  getBalanceBlock?: (token: string, data: string) => number
  history: SwarmHistorySource
  /** `eth_call` at the state block. Fails with a `SwarmReadError` */
  call: (to: string, data: string) => Promise<string>
  /** Whether the Safe had none of a token at `base.snapshot`, which is quick to ask. Not given: that is not known */
  hadNone?: (token: string) => Promise<boolean>
}

/** Transactions looked at by one `findMore` */
export const ROUND = 100
const INDEX_PAGE = 250
/** Index pages read by one `findMore`: a busy address is named hundreds of times a day */
const MAX_INDEX_PAGES = 8
/** At once. A reader has 16 requests at once for all it does, and a block takes about 5 */
const PARALLEL_BLOCKS = 6
const PARALLEL_CALLS = 12
/** Transactions that fail without one in between that works: then it is the node, and the search stops */
const MAX_FAILURES = 12
/** Ids of one NFT contract: an airdrop can send thousands in a transaction */
export const _MAX_IDS = 50
/** The same for a contract that the Safe used or the user added */
export const MAX_TRUSTED_IDS = 500
export const _RETRY_DELAYS = [1_000, 4_000]

/** The node did not answer, or has not what is needed */
const NOT_RETRIED = ['Missing', 'VerifyError', 'OutOfWindow', 'ClosedError']

type Holding = {
  type: TokenTransfer['type']
  address: string
  tokenId?: bigint
  /** How many ids of the contract were seen before this one */
  position: number
  /** The transfers after the state block: of an ERC-721 token the newest one says who has it, whatever was before */
  later: Array<{ place: number[]; value: bigint; isIn: boolean; isOut: boolean }>
  /** Asked for though no transaction may name it */
  isKnown?: boolean
}

type Info = { symbol: string; name: string; decimals?: number }

/** What is left of a symbol or name without case, punctuation, and other forms of the same letters */
const simplify = (text: string) =>
  text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')

/**
 * Whether it has letters or currency signs that can pass for Latin letters. Accents and emoji are no matter. Without
 * the `i` flag, which lets the Greek iota through: it folds to a combining mark
 */
const isDeceptive = (text: string) => /[^\P{L}a-zA-Z]|[^\P{Sc}$]/u.test(text.normalize('NFKD'))

const KNOWN_TEXTS = new Set(
  KNOWN_TOKENS.flatMap(({ symbol, name }) => [symbol, name])
    .concat('ETH', 'Ether', 'Ethereum')
    .map(simplify),
)

/** By contract, and apart for the NFTs of one that is an ERC-20 token as well, as those have no decimals */
const toInfoKey = ({ address, tokenId }: Holding) => (tokenId === undefined ? address : `${address}:nft`)

const getBalanceCall = (owner: string, { type, tokenId }: Pick<Holding, 'type' | 'tokenId'>): string => {
  if (tokenId === undefined) return CALLS.balanceOf(owner)
  return type === 'erc721' ? CALLS.ownerOf(tokenId) : CALLS.balanceOfId(owner, tokenId)
}

const getChange = ({ later }: Holding): bigint =>
  later.reduce(
    (sum, { value, isIn, isOut }) => sum + (isIn ? value : BigInt(0)) - (isOut ? value : BigInt(0)),
    BigInt(0),
  )

const isLater = (a: number[], b: number[]) => {
  const i = a.findIndex((value, n) => value !== b[n])
  return i >= 0 && a[i] > b[i]
}

const getLast = ({ type, later }: Holding) =>
  type === 'erc721' && later.length
    ? later.reduce((last, transfer) => (isLater(transfer.place, last.place) ? transfer : last))
    : undefined

const toKey = (found: unknown[]) =>
  JSON.stringify(found, (_, value) => (typeof value === 'bigint' ? value.toString() : value))

/** Runs `work` over `items`, a few at once, and stops at the first failure */
const runAll = async <T>(items: T[], parallel: number, work: (item: T) => Promise<void>) => {
  let next = 0
  let failure: unknown
  const run = async () => {
    while (next < items.length && !failure) {
      try {
        await work(items[next++])
      } catch (e) {
        failure ??= e
      }
    }
  }
  await Promise.all(Array.from({ length: parallel }, run))
  if (failure) throw failure
}

/**
 * Finds the tokens and NFTs of a Safe. The address index names the transactions with a log that names the Safe; each is
 * read from its verified block, and the transfers in it say which contracts to ask for a balance. The balances of
 * well-known tokens are read in any case, as they may be from before Swarm's first block.
 *
 * What it gives is verified, but something can be missing: what the index leaves out, what is in blocks that are not
 * on Swarm, and NFTs that do not log who gets them.
 */
export class TokenFinder {
  private state: TokenFinderState = {
    tokens: [],
    nfts: [],
    cutCollections: [],
    isLoading: false,
    checked: 0,
    total: 0,
    isIndexRead: false,
    missing: 0,
    failed: 0,
    isChangeWhole: false,
    unasked: 0,
    isSinceCut: false,
    named: [],
    unread: [],
    unlisted: [],
  }
  private readonly listeners = new Set<() => void>()
  private readonly owner: string
  private queue: SwarmEntry[] = []
  /** Those in the queue that could not be read */
  private readonly failed = new Set<SwarmEntry>()
  private before: SwarmPlace | null = null
  /** The newest place in the index that was looked at */
  private newest?: SwarmPlace
  /** Asked for while a search ran */
  private isUpdateLate = false
  /** What transactions after the state block name */
  private laterNaming: Array<{ block: number; addresses: string[] }> = []
  private updateError?: Error
  /** Of the index, as far as it was read. Newest first */
  private gaps: IndexGap[] = []
  private isStarted = false
  /** A transaction after the state block that the node does not have */
  private isChangeMissing = false
  /** Contracts that could not be read since the last `findMore`, so that one is not waited for again and again */
  private readonly unread = new Set<string>()
  private readonly holdings = new Map<string, Holding>()
  /**
   * At the state block. `none`: the contract refused to give one. `empty`: it gave no number, as one that is newer than
   * that block does. `failed`: the call could not be run to its end
   */
  private readonly balances = new Map<string, bigint | 'none' | 'empty' | 'failed'>()
  /** `failed`: as for a balance. Undefined for a token without decimals */
  private readonly infos = new Map<string, Info | 'failed' | undefined>()
  private readonly used = new Set<string>()
  /** Well-known tokens that the Safe had none of at the snapshot, and that no transaction since is known to bring */
  private readonly absent = new Set<string>()
  /**
   * Some of what happened since the snapshot is not on the node. A token that came with it is in no transaction that can
   * be read
   */
  private isSinceMissing = false
  /** The user wants to know also about those in `absent`, which takes thousands of reads */
  private isAskingAll = false
  /**
   * The contracts with a log about the Safe since the snapshot in what was read so far, after the state block only with a
   * transfer. `moved`: those of them with a transfer
   */
  private readonly named = new Set<string>()
  private readonly moved = new Set<string>()
  private added = new Set<string>()
  /** `added` changed while a search ran, maybe too late for it */
  private isAddedLate = false
  private readonly ids = new Map<string, number>()

  /** The block of the balances */
  private base: SwarmBase

  constructor(private readonly source: Source, owner: string) {
    this.base = source.getBase()
    this.owner = owner.toLowerCase()
    KNOWN_TOKENS.forEach(({ address, symbol, name, decimals }) => {
      this.infos.set(address, { symbol, name, decimals })
      this.holdings.set(address, { type: 'erc20', address, position: 0, later: [], isKnown: true })
    })
  }

  readonly getState = () => this.state

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Begins, unless it has */
  readonly start = () => {
    if (!this.isStarted) return this.findMore()
  }

  /** Looks at the next transactions. Also what to call again after an error */
  readonly findMore = async () => {
    if (this.state.isLoading) return
    // It may have been made long before
    if (!this.isStarted) this.base = this.source.getBase()
    this.isStarted = true
    this.unread.clear()
    this.set({ isLoading: true, error: undefined })
    try {
      await this.readContracts()
      await this.readIndex()
      await this.readTransactions(this.takeRound())
    } catch (e) {
      this.set({ error: e as Error })
    }
    await this.finish()
  }

  /** Reads the balance of every well-known token, also of those that the Safe had none of at the snapshot */
  readonly askAll = async () => {
    if (this.state.isLoading) return
    this.isAskingAll = true
    this.absent.clear()
    this.unread.clear()
    this.set({ isLoading: true })
    await this.readContracts()
    await this.finish()
  }

  /** The NFT contracts that the user added, of which more ids are looked at */
  readonly setAdded = async (addresses: string[]) => {
    this.added = new Set(addresses.map((address) => address.toLowerCase()))
    if (this.state.isLoading) this.isAddedLate = true
    if (this.state.isLoading || !this.isStarted) return
    if (!this.getUnasked().some(([, { address }]) => this.added.has(address) && !this.unread.has(address))) return

    this.set({ isLoading: true })
    await this.readContracts()
    await this.finish()
  }

  private async finish() {
    while (this.isAddedLate) {
      this.isAddedLate = false
      await this.readContracts()
    }
    this.set({ isLoading: false })
    if (this.isUpdateLate) await this.update()
  }

  /**
   * Shows the balances of the newer block that `source.getBase` gives by now, and looks at the transactions that came
   * to the index since. `source.call` answers for that block
   */
  readonly update = async () => {
    this.isUpdateLate = this.state.isLoading
    if (this.state.isLoading) return
    const base = this.source.getBase()
    if (!this.isStarted) this.base = base
    if (!this.isStarted) return
    const isMoved = base.blockHash !== this.base.blockHash
    this.base = base
    // Not that of a search that stopped, which only the user goes on with
    const { error } = this.state
    this.set({ isLoading: true, error: error === this.updateError ? undefined : error })
    this.unread.clear()
    try {
      if (isMoved) {
        // That all were asked for once holds for that block: the Safe had none of these, and nothing says that it got any
        this.holdings.forEach(({ isKnown, address }, key) => {
          if (isKnown && this.source.hadNone && this.balances.get(key) === BigInt(0) && !this.named.has(address)) {
            this.absent.add(key)
          }
        })
        this.isAskingAll = false
        this.balances.clear()
        this.laterNaming = this.laterNaming.filter(({ block, addresses }) => {
          if (block > base.block) return true
          addresses.forEach((address) => {
            this.named.add(address)
            this.absent.delete(address)
          })
        })
        // Nothing that is known is after a block newer than the index
        if (base.block > base.lastBlock) this.isChangeMissing = false
        this.holdings.forEach((holding) => {
          holding.later = holding.later.filter(({ place: [block] }) => block > this.getBalanceBlock(holding))
        })
        await this.readContracts()
      }
      await this.readNewer()
    } catch (e) {
      this.updateError = e as Error
      this.set({ error: this.state.error ?? this.updateError })
    }
    await this.finish()
  }

  /** The transactions that the index has by now and had not before */
  private async readNewer() {
    if (!this.newest) return
    const found = await readNewerEntries(
      (before) => this.retry(() => this.source.history.entries(this.owner, before, INDEX_PAGE)),
      this.newest,
    )
    if (!found.length) return

    this.newest = found[0]
    const entries = found.filter(({ roles, slot }) => roles & ROLE.TOPIC && slot > 0)
    const wanted = entries.filter(({ state }) => state === 'claim')
    const outside = entries.length - wanted.length
    this.queue.unshift(...wanted)
    this.set({ total: this.state.total + wanted.length, missing: this.state.missing + outside })
    if (outside) this.noteMissing(entries.filter(({ state }) => state === 'outside'))
    await this.readTransactions(wanted.slice(0, ROUND))
  }

  private set(change: Partial<TokenFinderState>) {
    this.state = { ...this.state, ...change }
    this.listeners.forEach((listener) => listener())
  }

  private async retry<T>(read: () => Promise<T>, attempt = 0): Promise<T> {
    try {
      return await read()
    } catch (e) {
      const { name } = e as Error
      const isFinal = NOT_RETRIED.includes(name) || FINAL_FOR_CALL.includes((e as SwarmReadError).code)
      if (isFinal || attempt >= _RETRY_DELAYS.length) throw e
      await new Promise((resolve) => setTimeout(resolve, _RETRY_DELAYS[attempt]))
      return this.retry(read, attempt + 1)
    }
  }

  private async readIndex() {
    const { base } = this
    const { history } = this.source
    for (let page = 0; page < MAX_INDEX_PAGES && !this.state.isIndexRead; page++) {
      // All that is after the state block first, so that it is known when that is done
      if (this.queue.length - this.failed.size >= ROUND && this.before && this.before.block <= base.block) return

      const found = await this.retry(() => history.entries(this.owner, this.before, INDEX_PAGE))
      this.gaps = addGaps(this.gaps, found)
      const entries = found.entries.filter(({ roles, slot }) => roles & ROLE.TOPIC && slot > 0)
      // Those after the verified blocks are for the next visit
      this.queue.push(...entries.filter(({ state }) => state === 'claim'))
      this.newest ??= getNewestPlace(found)
      const last = found.entries[found.entries.length - 1]
      if (last) this.before = { block: last.block, slot: last.slot }

      const outside = entries.filter(({ state }) => state === 'outside')
      const isCut = !!found.unread && found.unread.last > base.block
      this.noteMissing(outside)
      this.noteMissing([...this.gaps, ...(found.unread ? [found.unread] : [])].map(({ last }) => ({ block: last })))
      if (isCut || outside.some(({ block }) => block > base.block)) this.isChangeMissing = true
      this.set({
        total: this.state.total + entries.filter(({ state }) => state === 'claim').length,
        missing: this.state.missing + outside.length,
        isIndexRead: !found.more || !last,
        firstBlock: Math.max(found.indexFirst, this.gaps.length ? this.gaps[0].last + 1 : 0),
      })
    }
  }

  /** Whether nothing after a block is left to be looked at */
  private isReadSince({ block }: { block: number } = this.base): boolean {
    return (
      (this.state.isIndexRead || (this.before?.block ?? Infinity) <= block) &&
      !this.queue.some((entry) => entry.block > block)
    )
  }

  private noteMissing(places: Array<{ block: number }>) {
    const { snapshot } = this.base
    if (!snapshot || this.isSinceMissing || !places.some(({ block }) => block > snapshot.block)) return
    this.isSinceMissing = true
    this.show()
  }

  /**
   * First those in which the Safe did nothing itself, as someone sent it something: a Safe that trades has thousands
   * of the others, with the same few tokens. Those that failed before come last, so that they hold up nothing.
   */
  private takeRound(): SwarmEntry[] {
    const getRank = (entry: SwarmEntry) => (this.failed.has(entry) ? 2 : entry.roles & ROLE.EMITTER ? 1 : 0)
    return [0, 1, 2].flatMap((rank) => this.queue.filter((entry) => getRank(entry) === rank)).slice(0, ROUND)
  }

  private async readTransactions(entries: SwarmEntry[]) {
    let isChanged = false
    let failures = 0
    let reading: Promise<void> | undefined

    // The contracts are asked while the next blocks are read, so that what is found is shown soon
    const readContracts = async () => {
      while (isChanged) {
        isChanged = false
        await this.readContracts()
      }
    }

    const readOne = async (entry: SwarmEntry) => {
      let transaction: SwarmTransaction | undefined
      try {
        transaction = await this.retry(() => this.source.history.transaction(entry))
      } catch (e) {
        if ((e as Error).name !== 'Missing') {
          this.failed.add(entry)
          // To the back, so that the next try begins with another one
          this.queue = this.queue.filter((other) => other !== entry).concat(entry)
          this.set({ failed: this.failed.size, failure: (e as Error).message })
          if (++failures >= MAX_FAILURES) throw e
          return
        }
      }
      failures = 0
      this.failed.delete(entry)
      this.queue = this.queue.filter((other) => other !== entry)
      if (!transaction) this.noteMissing([entry])
      if (!transaction && entry.block > this.base.block) this.isChangeMissing = true
      if (transaction && this.addTransaction(entry, transaction)) isChanged = true
      this.set({
        failed: this.failed.size,
        checked: this.state.checked + (transaction ? 1 : 0),
        total: this.state.total - (transaction ? 0 : 1),
        missing: this.state.missing + (transaction ? 0 : 1),
      })
      if (isChanged && !reading) {
        reading = readContracts().finally(() => {
          reading = undefined
        })
      }
    }

    try {
      await runAll(entries, PARALLEL_BLOCKS, readOne)
    } finally {
      await reading
    }
    await this.readContracts()
  }

  /** Of one that could not be read again it is an older one than `base` */
  private getBalanceBlock(holding: Holding): number {
    return Math.min(
      this.base.block,
      this.source.getBalanceBlock?.(holding.address, getBalanceCall(this.owner, holding)) ?? Infinity,
    )
  }

  /** Whether there is anything in it that was not known */
  private addTransaction({ block, slot }: SwarmPlace, transaction: SwarmTransaction): boolean {
    const used = readUsedTokens(this.owner, transaction)
    const transfers = readTransfers(this.owner, transaction)
    used.forEach((address) => this.used.add(address))
    const moved = transfers.map(({ token }) => token)
    // The balance at the state block is the same whatever came after it, until the state goes past that
    const isAfterState = block > this.base.block
    const naming = isAfterState ? [] : readNamingContracts(this.owner, transaction)
    if (isAfterState) this.laterNaming.push({ block, addresses: readNamingContracts(this.owner, transaction) })
    const count = this.named.size
    // Of any that names the Safe it can have received something since. What was before, the snapshot tells
    if (block > (this.base.snapshot?.block ?? 0)) {
      moved.forEach((token) => this.moved.add(token))
      for (const address of [...used, ...moved, ...naming]) {
        this.named.add(address)
        this.absent.delete(address)
      }
    }

    for (const { type, token, from, to, value, tokenId, logIndex } of transfers) {
      const key = tokenId === undefined ? token : `${token}:${tokenId}`
      let holding = this.holdings.get(key)
      if (!holding) {
        const position = tokenId === undefined ? 0 : this.ids.get(token) ?? 0
        if (tokenId !== undefined) this.ids.set(token, position + 1)
        holding = { type, address: token, tokenId, position, later: [] }
        this.holdings.set(key, holding)
      }
      if (block <= this.getBalanceBlock(holding)) continue

      const place = [block, slot, logIndex]
      holding.later.push({ place, value, isIn: to === this.owner, isOut: from === this.owner })
    }
    return used.length > 0 || transfers.length > 0 || this.named.size > count
  }

  /** One id too many. The contract can turn out to be a used one later, so its ids are kept */
  private isCut({ address, position }: Holding): boolean {
    return position >= (this.used.has(address) || this.added.has(address) ? MAX_TRUSTED_IDS : _MAX_IDS)
  }

  private getUnasked(): [string, Holding][] {
    return Array.from(this.holdings.entries()).filter(
      ([key, holding]) => !this.balances.has(key) && !this.absent.has(key) && !this.isCut(holding),
    )
  }

  /** Undefined when the contract reverts: that is its own answer */
  private async ask(to: string, data: string): Promise<string | undefined> {
    try {
      return await this.retry(() => this.source.call(to, data))
    } catch (e) {
      if ((e as SwarmReadError).code === REVERTED) return
      throw e
    }
  }

  private async readBalance({ type, address, tokenId }: Holding): Promise<bigint | 'none' | 'empty'> {
    const answer = await this.ask(address, getBalanceCall(this.owner, { type, tokenId }))
    if (type !== 'erc721' || tokenId === undefined) {
      return answer === undefined ? 'none' : decodeUint(answer) ?? 'empty'
    }
    // Reverts for an id that did not exist yet
    const holder = decodeAddress(answer ?? '0x')
    return BigInt(holder === this.owner ? 1 : 0)
  }

  private async readInfo({ type, address }: Holding): Promise<Info | undefined> {
    // Optional: a token without them is still one
    const askText = (data: string) =>
      this.ask(address, data).catch((e: SwarmReadError) => {
        if (!FINAL_FOR_CALL.includes(e.code)) throw e
        return undefined
      })
    const [symbol, name, decimals] = await Promise.all([
      askText(CALLS.symbol),
      askText(CALLS.name),
      type === 'erc20' ? this.ask(address, CALLS.decimals) : undefined,
    ])
    const places = decodeUint(decimals ?? '0x')
    // The type is uint8. Without it no amount can be shown
    if (type === 'erc20' && (places === undefined || places > BigInt(255))) return
    return {
      symbol: decodeText(symbol ?? '0x') ?? '',
      name: decodeText(name ?? '0x') ?? '',
      decimals: Number(places ?? 0),
    }
  }

  /** What the Safe has of it at the state block, and what changed since */
  private getAmounts(key: string, holding: Holding): { balance: bigint; change: bigint } | undefined {
    const balance = this.balances.get(key)
    const last = getLast(holding)
    if (last && balance === 'failed') {
      // Some halt for an id that did not exist yet. The transfers since then say who has it
      return { balance: BigInt(last.isIn ? 0 : 1), change: BigInt(last.isIn ? 1 : -1) }
    }
    if (typeof balance !== 'bigint') return
    // There is only one: the transfers seen so far need not add up
    return { balance, change: last ? BigInt(last.isIn ? 1 : 0) - balance : getChange(holding) }
  }

  /** Asks the contracts what is not known yet, and shows what is */
  private async readContracts() {
    // One that cannot be read must not keep the others from being shown
    const readOne = async ({ address }: Holding, read: () => Promise<void>) => {
      if (this.unread.has(address)) return
      try {
        await read()
      } catch {
        this.unread.add(address)
      }
    }

    // Asking again would end the same way
    const orFailed = (e: SwarmReadError): 'failed' => {
      if (!FINAL_FOR_CALL.includes(e.code)) throw e
      return 'failed'
    }

    await runAll(this.getUnasked(), PARALLEL_CALLS, ([key, holding]) =>
      readOne(holding, async () => {
        const { isKnown, address } = holding
        if (isKnown && !this.isAskingAll && !this.named.has(address) && (await this.source.hadNone?.(address))) {
          // A transaction can have named it meanwhile
          if (!this.named.has(address)) {
            this.absent.add(key)
            return
          }
        }
        this.balances.set(key, await this.readBalance(holding).catch(orFailed))
      }),
    )

    const nameless = new Map<string, Holding>()
    this.holdings.forEach((holding, key) => {
      const amounts = this.getAmounts(key, holding)
      const isHeld = amounts && (amounts.balance > 0 || amounts.change !== BigInt(0))
      if (isHeld && !this.infos.has(toInfoKey(holding))) nameless.set(toInfoKey(holding), holding)
    })
    await runAll(Array.from(nameless.entries()), PARALLEL_CALLS, ([key, holding]) =>
      readOne(holding, async () => {
        this.infos.set(key, await this.readInfo(holding).catch(orFailed))
      }),
    )
    this.show()
  }

  private getTrust({ address, type }: Holding, { symbol, name }: Info): TokenTrust {
    const isKnown = KNOWN_TOKENS.some((token) => token.address === address)
    if (isKnown) return 'known'
    // Many an NFT collection has the name of a token, such as Pepe
    const texts = type === 'erc20' ? [symbol, name] : [symbol]
    if (texts.some((text) => KNOWN_TEXTS.has(simplify(text)))) return 'lookalike'
    return this.used.has(address) && !isDeceptive(symbol + name) ? 'used' : 'unknown'
  }

  private show() {
    const tokens: FoundToken[] = []
    const nfts: FoundNft[] = []
    const cut = new Set<string>()
    const unlisted = new Map<string, { address: string; isNft: boolean }>()
    this.holdings.forEach((holding, key) => {
      const { address, type, tokenId } = holding
      if (this.isCut(holding)) cut.add(address)
      const amounts = this.getAmounts(key, holding)
      const info = this.infos.get(toInfoKey(holding))
      const balance = this.balances.get(key)
      const addUnlisted = () => unlisted.set(toInfoKey(holding), { address, isNft: tokenId !== undefined })
      if ((balance === 'failed' && !amounts) || (balance === 'empty' && getChange(holding) > 0)) addUnlisted()
      if (!amounts || (amounts.balance === BigInt(0) && amounts.change === BigInt(0))) return
      if (!info || info === 'failed') {
        if (this.infos.has(toInfoKey(holding)) && getAmount(amounts) > 0) addUnlisted()
        return
      }

      const { symbol, name, decimals = 0 } = info
      const found = { address, symbol, name, trust: this.getTrust(holding, info), ...amounts }
      if (tokenId === undefined) tokens.push({ ...found, decimals })
      else if (type !== 'erc20') nfts.push({ ...found, tokenId, type })
    })
    const isWanted = (address: string) =>
      this.used.has(address) || this.added.has(address) || KNOWN_TOKENS.some((token) => token.address === address)
    const isChangeWhole =
      !this.isChangeMissing && !this.gaps.some(({ last }) => last > this.base.block) && this.isReadSince()
    const named = Array.from(this.named).filter((address) => !this.moved.has(address))
    // The same arrays as long as nothing in them changes, so that a view need not compare them
    this.set({
      tokens: toKey(tokens) === toKey(this.state.tokens) ? this.state.tokens : tokens,
      nfts: toKey(nfts) === toKey(this.state.nfts) ? this.state.nfts : nfts,
      isChangeWhole,
      unasked: this.absent.size,
      isSinceCut: this.isSinceMissing || !this.isReadSince(this.base.snapshot),
      named: named.join() === this.state.named.join() ? this.state.named : named,
      cutCollections: Array.from(cut),
      unread: Array.from(this.unread),
      // Those that matter to the user first, as a view may cut the list
      unlisted: Array.from(unlisted.values()).sort((a, b) => Number(isWanted(b.address)) - Number(isWanted(a.address))),
    })
  }
}

/** How many an owner has now, as far as is known */
export const getAmount = ({ balance, change }: Pick<Found, 'balance' | 'change'>): bigint => balance + change

/** Whether to show it among the assets, rather than behind a warning */
export const isTrusted = ({ trust }: Pick<Found, 'trust'>): boolean => trust === 'known' || trust === 'used'

/**
 * The ids of an NFT contract that an owner has at the state block, for a contract that lists them (ERC-721's optional
 * enumeration). None for another one, and all others when a call cannot be run to its end, which `call` reports.
 */
export const readOwnedIds = async (call: Source['call'], token: string, owner: string): Promise<bigint[]> => {
  const ids: (bigint | undefined)[] = []
  try {
    const count = Number(decodeUint(await call(token, CALLS.balanceOf(owner))) ?? 0)
    const indexes = Array.from({ length: Math.min(count, MAX_TRUSTED_IDS) }, (_, i) => i)
    await runAll(indexes, PARALLEL_CALLS, async (i) => {
      try {
        ids[i] = decodeUint(await call(token, CALLS.tokenOfOwnerByIndex(owner, i)))
      } catch (e) {
        const { code } = e as SwarmReadError
        // One that cannot be read says nothing about the next
        if (code === REVERTED || !FINAL_FOR_CALL.includes(code)) throw e
      }
    })
  } catch (e) {
    if (!FINAL_FOR_CALL.includes((e as SwarmReadError).code)) throw e
  }
  // Always in the contract's order, whichever call was answered first
  return ids.filter((id): id is bigint => id !== undefined)
}
