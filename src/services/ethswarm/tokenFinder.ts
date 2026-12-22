import { ROLE } from './activity'
import type { SwarmBase, SwarmEntry, SwarmHistorySource, SwarmPlace, SwarmTransaction } from './client'
import { KNOWN_TOKENS } from './knownTokens'
import type { SwarmReadError } from './reader'
import { CALLS, decodeAddress, decodeText, decodeUint } from './tokenCalls'
import { readTransfers, readUsedTokens, type TokenTransfer } from './tokenTransfers'

/**
 * Why a token is shown as an asset, or `unknown`: nothing says that it is more than spam. `lookalike` is unknown too,
 * and has the symbol of a well-known token.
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
  /** NFT contracts that sent more ids than are looked at */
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
  /** Every transaction after the state block was looked at, so every `change` is whole */
  isChangeWhole: boolean
  /** The first block the index covers */
  firstBlock?: number
}

type Source = {
  base: SwarmBase
  history: SwarmHistorySource
  /** `eth_call` at the state block. Fails with a `SwarmReadError` */
  call: (to: string, data: string) => Promise<string>
}

/** Transactions looked at by one `findMore` */
export const ROUND = 100
const INDEX_PAGE = 250
/** Index pages read by one `findMore`: a busy address is named hundreds of times a day */
const MAX_INDEX_PAGES = 8
/** At once. A reader has 16 requests at once for all it does, and a block takes about 5 */
const PARALLEL_BLOCKS = 6
const PARALLEL_CALLS = 12
/** Ids of one NFT contract: an airdrop can send thousands in a transaction */
export const MAX_IDS = 50
export const RETRY_DELAYS = [1_000, 4_000]

/** Codes of public/ethswarm/src/rpc.mjs for what the contract itself did: reverted, halted or read too much */
const CONTRACT_FAILED = [3, -32000, -32005]
/** The node did not answer, or has not what is needed */
const NOT_RETRIED = ['Missing', 'VerifyError', 'OutOfWindow']

type Holding = {
  type: TokenTransfer['type']
  address: string
  tokenId?: bigint
  change: bigint
  /** ERC-721 only: the newest transfer after the state block says who has it, whatever was seen of those before */
  last?: { place: number[]; isIn: boolean }
}

type Info = { symbol: string; name: string; decimals?: number }

const isLater = (a: number[], b: number[]) => {
  const i = a.findIndex((value, n) => value !== b[n])
  return i >= 0 && a[i] > b[i]
}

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
    isChangeWhole: false,
  }
  private readonly listeners = new Set<() => void>()
  private readonly owner: string
  private queue: SwarmEntry[] = []
  private before: SwarmPlace | null = null
  private isKnownRead = false
  private readonly holdings = new Map<string, Holding>()
  /** At the state block. Undefined for a contract that did not answer like a token */
  private readonly balances = new Map<string, bigint | undefined>()
  private readonly infos = new Map<string, Info | undefined>()
  private readonly used = new Set<string>()
  private readonly ids = new Map<string, number>()

  constructor(private readonly source: Source, owner: string) {
    this.owner = owner.toLowerCase()
    KNOWN_TOKENS.forEach(({ address, symbol, name, decimals }) => {
      this.infos.set(address, { symbol, name, decimals })
      this.holdings.set(address, { type: 'erc20', address, change: BigInt(0) })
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
    if (!this.isKnownRead && !this.state.error) return this.findMore()
  }

  /** Looks at the next transactions. Also what to call again after an error */
  readonly findMore = async () => {
    if (this.state.isLoading) return
    this.set({ isLoading: true, error: undefined })
    try {
      if (!this.isKnownRead) {
        await this.readContracts()
        this.isKnownRead = true
      }
      await this.readIndex()
      await this.readTransactions(this.takeRound())
      this.set({ isLoading: false })
    } catch (e) {
      this.set({ isLoading: false, error: e as Error })
    }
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
      const isFinal = NOT_RETRIED.includes(name) || CONTRACT_FAILED.includes((e as SwarmReadError).code)
      if (isFinal || attempt >= RETRY_DELAYS.length) throw e
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS[attempt]))
      return this.retry(read, attempt + 1)
    }
  }

  private async readIndex() {
    const { base, history } = this.source
    for (let page = 0; page < MAX_INDEX_PAGES && !this.state.isIndexRead; page++) {
      // All that is after the state block first, so that it is known when that is done
      if (this.queue.length >= ROUND && this.before && this.before.block <= base.block) return

      const found = await this.retry(() => history.entries(this.owner, this.before, INDEX_PAGE))
      const entries = found.entries.filter(({ roles, slot }) => roles & ROLE.TOPIC && slot > 0)
      // Those after the verified blocks are for the next visit
      this.queue.push(...entries.filter(({ state }) => state === 'claim'))
      const last = found.entries[found.entries.length - 1]
      if (last) this.before = { block: last.block, slot: last.slot }

      const outside = entries.filter(({ state }) => state === 'outside').length
      this.set({
        total: this.state.total + entries.filter(({ state }) => state === 'claim').length,
        missing: this.state.missing + outside,
        isIndexRead: !found.more || !last,
        firstBlock: found.indexFirst,
      })
    }
  }

  /**
   * First those in which the Safe did nothing itself, as someone sent it something: a Safe that trades has thousands
   * of the others, with the same few tokens.
   */
  private takeRound(): SwarmEntry[] {
    const isSent = ({ roles }: SwarmEntry) => !(roles & ROLE.EMITTER)
    return [...this.queue.filter(isSent), ...this.queue.filter((entry) => !isSent(entry))].slice(0, ROUND)
  }

  private async readTransactions(entries: SwarmEntry[]) {
    let isChanged = false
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
        if ((e as Error).name !== 'Missing') throw e
      }
      this.queue = this.queue.filter((other) => other !== entry)
      if (transaction && this.addTransaction(entry, transaction)) isChanged = true
      this.set({
        checked: this.state.checked + (transaction ? 1 : 0),
        total: this.state.total - (transaction ? 0 : 1),
        missing: this.state.missing + (transaction ? 0 : 1),
      })
      if (isChanged && !reading) {
        reading = readContracts().finally(() => {
          reading = undefined
        })
        // Awaited below, where its failure is thrown
        reading.catch(() => {})
      }
    }

    try {
      await runAll(entries, PARALLEL_BLOCKS, readOne)
    } finally {
      await reading
    }
    await this.readContracts()
  }

  /** Whether there is anything in it that was not known */
  private addTransaction({ block, slot }: SwarmPlace, transaction: SwarmTransaction): boolean {
    const isAfterState = block > this.source.base.block
    const used = readUsedTokens(this.owner, transaction)
    const transfers = readTransfers(this.owner, transaction)
    used.forEach((address) => this.used.add(address))

    for (const { type, token, from, to, value, tokenId, logIndex } of transfers) {
      const key = tokenId === undefined ? token : `${token}:${tokenId}`
      let holding = this.holdings.get(key)
      if (!holding) {
        if (tokenId !== undefined) {
          const count = this.ids.get(token) ?? 0
          if (count >= MAX_IDS) {
            this.cutCollection(token)
            continue
          }
          this.ids.set(token, count + 1)
        }
        holding = { type, address: token, tokenId, change: BigInt(0) }
        this.holdings.set(key, holding)
      }
      if (!isAfterState) continue

      if (to === this.owner) holding.change += value
      if (from === this.owner) holding.change -= value
      const place = [block, slot, logIndex]
      if (!holding.last || isLater(place, holding.last.place)) holding.last = { place, isIn: to === this.owner }
    }
    return used.length > 0 || transfers.length > 0
  }

  private cutCollection(address: string) {
    if (this.state.cutCollections.includes(address)) return
    this.set({ cutCollections: this.state.cutCollections.concat(address) })
  }

  /** Undefined when the contract failed: that is its own doing, and no reason to stop */
  private async ask(to: string, data: string): Promise<string | undefined> {
    try {
      return await this.retry(() => this.source.call(to, data))
    } catch (e) {
      if (CONTRACT_FAILED.includes((e as SwarmReadError).code)) return
      throw e
    }
  }

  private async readBalance({ type, address, tokenId }: Holding): Promise<bigint | undefined> {
    if (tokenId === undefined) return decodeUint((await this.ask(address, CALLS.balanceOf(this.owner))) ?? '0x')
    if (type === 'erc1155') {
      return decodeUint((await this.ask(address, CALLS.balanceOfId(this.owner, tokenId))) ?? '0x')
    }
    // Reverts for an id that did not exist yet
    const holder = decodeAddress((await this.ask(address, CALLS.ownerOf(tokenId))) ?? '0x')
    return BigInt(holder === this.owner ? 1 : 0)
  }

  private async readInfo({ type, address }: Holding): Promise<Info | undefined> {
    const [symbol, name, decimals] = await Promise.all([
      this.ask(address, CALLS.symbol),
      this.ask(address, CALLS.name),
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
    if (balance === undefined) return
    if (holding.type !== 'erc721' || !holding.last) return { balance, change: holding.change }
    // There is only one: the transfers seen so far need not add up
    return { balance, change: BigInt(holding.last.isIn ? 1 : 0) - balance }
  }

  /** Asks the contracts what is not known yet, and shows what is */
  private async readContracts() {
    const unread = Array.from(this.holdings.entries()).filter(([key]) => !this.balances.has(key))
    await runAll(unread, PARALLEL_CALLS, async ([key, holding]) => {
      this.balances.set(key, await this.readBalance(holding))
    })

    const nameless = new Map<string, Holding>()
    this.holdings.forEach((holding, key) => {
      const amounts = this.getAmounts(key, holding)
      const isHeld = amounts && (amounts.balance > 0 || amounts.change !== BigInt(0))
      if (isHeld && !this.infos.has(holding.address)) nameless.set(holding.address, holding)
    })
    await runAll(Array.from(nameless.values()), PARALLEL_CALLS, async (holding) => {
      this.infos.set(holding.address, await this.readInfo(holding))
    })
    this.show()
  }

  private getTrust(address: string, symbol: string): TokenTrust {
    const lower = symbol.toLowerCase()
    const isKnown = KNOWN_TOKENS.some((token) => token.address === address)
    if (isKnown) return 'known'
    if (KNOWN_TOKENS.some((token) => token.symbol.toLowerCase() === lower) || lower === 'eth') return 'lookalike'
    return this.used.has(address) ? 'used' : 'unknown'
  }

  private show() {
    const tokens: FoundToken[] = []
    const nfts: FoundNft[] = []
    this.holdings.forEach((holding, key) => {
      const { address, type, tokenId } = holding
      const amounts = this.getAmounts(key, holding)
      const info = this.infos.get(address)
      if (!amounts || !info || (amounts.balance === BigInt(0) && amounts.change === BigInt(0))) return

      const { symbol, name, decimals = 0 } = info
      const found = { address, symbol, name, trust: this.getTrust(address, symbol), ...amounts }
      if (tokenId === undefined) tokens.push({ ...found, decimals })
      else if (type !== 'erc20') nfts.push({ ...found, tokenId, type })
    })
    const isChangeWhole =
      (this.state.isIndexRead || (this.before?.block ?? Infinity) <= this.source.base.block) &&
      !this.queue.some(({ block }) => block > this.source.base.block)
    // The same arrays as long as nothing in them changes, so that a view need not compare them
    this.set({
      tokens: toKey(tokens) === toKey(this.state.tokens) ? this.state.tokens : tokens,
      nfts: toKey(nfts) === toKey(this.state.nfts) ? this.state.nfts : nfts,
      isChangeWhole,
    })
  }
}

/** How many an owner has now, as far as is known */
export const getAmount = ({ balance, change }: Pick<Found, 'balance' | 'change'>): bigint => balance + change

/** Whether to show it among the assets, rather than behind a warning */
export const isTrusted = ({ trust }: Pick<Found, 'trust'>): boolean => trust === 'known' || trust === 'used'

/**
 * The ids of an NFT contract that an owner has at the state block, for a contract that lists them (ERC-721's optional
 * enumeration). None for another one.
 */
export const readOwnedIds = async (call: Source['call'], token: string, owner: string): Promise<bigint[]> => {
  const ids: bigint[] = []
  try {
    const count = Number(decodeUint(await call(token, CALLS.balanceOf(owner))) ?? 0)
    const indexes = Array.from({ length: Math.min(count, MAX_IDS) }, (_, i) => i)
    await runAll(indexes, PARALLEL_CALLS, async (i) => {
      const id = decodeUint(await call(token, CALLS.tokenOfOwnerByIndex(owner, i)))
      if (id !== undefined) ids.push(id)
    })
  } catch (e) {
    if (!CONTRACT_FAILED.includes((e as SwarmReadError).code)) throw e
  }
  return ids
}
