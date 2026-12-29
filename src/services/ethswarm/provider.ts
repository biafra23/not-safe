import { StaticJsonRpcProvider } from '@ethersproject/providers'
import { ens_normalize as ensNormalize } from '@adraffy/ens-normalize'
import { getAddress, isAddress } from 'ethers/lib/utils'
import { ClosedError } from './errors'
import { formatBlock, formatBlockTime } from './format'
import { SwarmPrices } from './prices'
import type { NameAddress, SwarmBase } from './client'
import type { SwarmReader } from './reader'
import { CALLS } from './tokenCalls'

const MAX_APP_ANSWERS = 200

/** The address of a name is not taken from a state older than this, in seconds: its owner can have set another one */
export const MAX_NAME_AGE = 5 * 60
/** The name of the error where only an older one is known. A newer state may be read shortly */
export const OLD_ADDRESS = 'OldAddress'

/** Read of the wallet and of addresses in forms too */
const OF_ANY_ACCOUNT = ['eth_getCode', 'eth_getBalance', 'eth_getTransactionCount']
/** After this many tries at a newer block, what waits for one fails, so that the page can say so */
const MAX_FAILURES = 3
const OF_ACCOUNT = [...OF_ANY_ACCOUNT, 'eth_getStorageAt']

/** What a token says of itself, which stays the same */
const LASTING_CALLS = [CALLS.name, CALLS.symbol, CALLS.decimals]
/** `balanceOf` and `allowance`, beside those that say what a token is */
const TOKEN_CALLS = ['0x70a08231', '0xdd62ed3e', ...LASTING_CALLS]
const OWNER_OF = CALLS.ownerOf(BigInt(0)).slice(0, 10)

const getTarget = ([target]: unknown[]): string | undefined =>
  (typeof target === 'string' ? target : (target as { to?: string } | undefined)?.to)?.toLowerCase()

const getData = ([call]: unknown[]): string => (call as { data?: string } | undefined)?.data ?? ''

const toBalanceKey = (token: string, data: string) => `${token}:${data}`.toLowerCase()

const isNothing = (value: unknown) => typeof value === 'string' && /^0x0*$/.test(value)

const isNormalized = (name: string): boolean => {
  try {
    return ensNormalize(name) === name
  } catch {
    return false
  }
}

/** An ethers 5 provider for Ethereum mainnet that asks a SwarmReader instead of an RPC node. */
export class SwarmProvider extends StaticJsonRpcProvider {
  readonly prices: SwarmPrices
  /** Goes to the newest block now, and not only when it is due */
  lookForNewest?: () => void
  /** The balances of tokens are of this block or a newer one */
  assetsBase: SwarmBase
  /** The block that they were read again at last, as far as they could be */
  newestAssetsBase: SwarmBase

  /** `getSafeAddress`: the Safe that is open */
  constructor(private readonly reader: SwarmReader, private readonly getSafeAddress?: () => string | undefined) {
    // The URL is never contacted: `send` is the only way out of a JsonRpcProvider, and it is replaced
    super('http://swarm.invalid', 1)
    // An ENS name may point to a web gateway (EIP-3668), which is neither verified nor on Swarm
    this.disableCcipRead = true
    this.assetsBase = this.newestAssetsBase = reader.base
    // Prices are read anew with the tokens, so one can be newer than this says, but never older
    const getBase = () => this.newestAssetsBase
    this.prices = new SwarmPrices({
      get base() {
        return getBase()
      },
      request: (request) => reader.request(request),
    })
  }

  private get safe(): string | undefined {
    return this.getSafeAddress?.()?.toLowerCase()
  }

  /**
   * Goes to the newest block that `toNewest` finds. All that is known of the open Safe itself is read again there, its
   * ETH included, and what is asked of it meanwhile waits. False where that failed: then what is known stays, and what
   * waits does so for a few more tries, and fails then
   */
  async goToNewest(toNewest: () => Promise<SwarmBase | undefined>, tries = MAX_FAILURES): Promise<boolean> {
    this.reader.hold((_, params) => !!this.safe && getTarget(params) === this.safe)
    let base: SwarmBase | undefined
    try {
      base = await toNewest()
    } finally {
      // Nothing moved, unless an earlier try did
      if (!base && !this.isBetween) this.reader.release()
      else if (!base) this.noteFailure(tries)
    }
    if (!base) return false

    if (base.blockHash === this.base.blockHash) {
      if (this.assetsBase.blockHash === base.blockHash) this.assetsBase = base
      if (this.newestAssetsBase.blockHash === base.blockHash) this.newestAssetsBase = base
      this.reader.moveTo(base)
    } else {
      this.isBetween = true
      const newest = base
      // Another one can be open once it is read
      const { safe } = this
      const move = () => {
        // Of all other Safes, and of any account that no token balance is about
        this.reader.forget((method, params) => {
          const target = getTarget(params)
          if (method === 'eth_call') {
            return !!target && target !== safe && (this.contracts.has(target.slice(2)) || this.accounts.has(target))
          }
          return OF_ACCOUNT.includes(method) && target !== safe
        })
        this.reader.moveTo(newest)
        this.hasMoved = true
      }
      const { kept } = await this.reader.readAgain((_, params) => !!safe && getTarget(params) === safe, move)
      if (kept.length) {
        this.noteFailure(tries)
        return false
      }
    }
    this.isBetween = false
    this.failures = 0
    this.reader.release()
    return true
  }

  /** Nothing goes to a newer block any more, so nothing waits for that */
  stop() {
    this.reader.failHeld(new ClosedError(), () => true)
    // Its connection answers nothing any more either
    this.reader.release()
  }

  private failures = 0

  private noteFailure(tries: number) {
    if (++this.failures < tries) return
    const { safe } = this
    const error = new Error('this Swarm node does not have all of the Safe at the newest block')
    this.reader.failHeld(error, (_, params) => getTarget(params) === safe)
  }

  /** The worker reads the state at another block than `base` */
  private isBetween = false
  private hasMoved = false
  /** Whose storage was read, as of a Safe that is looked for while none is open */
  private readonly accounts = new Set<string | undefined>()

  /**
   * Reads again what contracts keep for the Safe, such as tokens. Prices are read anew when they are asked for next.
   * A balance that cannot be read now stays as it is, and so does `assetsBase` then. False where that is so for all
   */
  async readAssetsAgain(): Promise<boolean> {
    const { base, safe } = this
    const isAsset = (method: string, params: unknown[], _value?: unknown) =>
      !!safe &&
      method === 'eth_call' &&
      getTarget(params) !== safe &&
      (getData(params).toLowerCase().includes(safe.slice(2)) || getData(params).startsWith(OWNER_OF))
    const before = this.newestAssetsBase.block
    const move = () => {
      this.newestAssetsBase = base
      this.reader.forget(
        (method, params, value) =>
          method === 'eth_call' &&
          getTarget(params) !== safe &&
          (!isAsset(method, params) || isNothing(value)) &&
          !(LASTING_CALLS.includes(getData(params)) && typeof value === 'string' && value !== '0x'),
      )
    }
    // Of what the Safe has none of there can be many. They are read when they are asked for next, if they are
    const isHeld: typeof isAsset = (method, params, value) => isAsset(method, params) && !isNothing(value)
    const { read, kept } = await this.reader.readAgain(isHeld, move, true)
    const older = new Set(
      kept.map((key) => {
        const [, params] = JSON.parse(key)
        return toBalanceKey(getTarget(params) as string, getData(params))
      }),
    )
    this.olderBalances.forEach((_, key) => !older.has(key) && this.olderBalances.delete(key))
    older.forEach((key) => this.olderBalances.has(key) || this.olderBalances.set(key, before))
    if (kept.length && !read) return false
    if (!kept.length) this.assetsBase = base
    return true
  }

  private readonly olderBalances = new Map<string, number>()

  /** The block that the kept answer to a call for a balance is at least of */
  getBalanceBlock(token: string, data: string): number {
    return this.olderBalances.get(toBalanceKey(token, data)) ?? this.newestAssetsBase.block
  }

  get base() {
    return this.reader.base
  }

  get owners() {
    return this.reader.owners
  }

  get history() {
    return this.reader.history
  }

  blockTime(block: number) {
    return this.reader.blockTime(block)
  }

  tryCall(to: string, data: string) {
    return this.reader.tryCall(to, data)
  }

  hadNone(token: string, owner: string) {
    return this.reader.hadNone(token, owner)
  }

  /**
   * For Safe Apps, which may ask for anything: what they ask for neither counts as the app's own failed reads nor
   * stays in memory without a limit.
   */
  createForSafeApps(): SwarmProvider {
    return new SwarmProvider(this.reader.separate(MAX_APP_ANSWERS))
  }

  newestAccount(address: string) {
    return this.reader.newestAccount(address)
  }

  async resolveName(nameOrPromise: string | Promise<string>): Promise<string | null> {
    const name = await nameOrPromise
    if (isAddress(name)) return getAddress(name)

    const { address } = await this.findAddress(name)
    return address
  }

  private checkNameAge({ block, timestamp }: Pick<SwarmBase, 'block' | 'timestamp'>) {
    if (Date.now() / 1000 - timestamp <= MAX_NAME_AGE) return
    const at = `${formatBlock(block)} ${formatBlockTime(timestamp)}`
    const error = new Error(`the newest state here is of block ${at}, and the name may have another address since`)
    // Nothing newer comes by itself where the snapshot is used
    if (this.base.snapshotReason) throw error
    this.lookForNewest?.()
    throw Object.assign(error, { name: OLD_ADDRESS })
  }

  /** The address of a name and the block that it is of. Fails where only an old one is known */
  async findAddress(name: string): Promise<NameAddress> {
    const normal = ensNormalize(name)
    // Before the reads, which would be for nothing. In between two blocks the worker is at the newer one already
    if (!this.isBetween) this.checkNameAge(this.base)
    const { address, block, timestamp } = await this.reader.ensAddress(normal)
    this.checkNameAge({ block, timestamp })
    return { address: address && getAddress(address), block, timestamp }
  }

  async lookupAddress(addressOrPromise: string | Promise<string>): Promise<string | null> {
    const name = await this.reader.ens({ address: getAddress(await addressOrPromise) })
    // Anyone can set any text as the name of their address. ENS's normal form (ENSIP-15, which ethers 5 has no
    // complete version of) rules out those that mix alphabets or hide characters to look like another name
    return name && isNormalized(name) ? name : null
  }

  send(method: string, params: Array<unknown>): Promise<any> {
    const safe = this.getSafeAddress?.()?.slice(2).toLowerCase()
    const namesSafe = !!safe && JSON.stringify(params).toLowerCase().includes(safe)
    // What a token does not answer at a later block is no reason to go back with all that is known by then
    const isOfToken = method === 'eth_call' && TOKEN_CALLS.some((call) => getData(params).startsWith(call))
    const isNeeded = this.hasMoved
      ? this.isOfSafe(method, params, safe) && !(safe && isOfToken)
      : namesSafe || this.isOfSafe(method, params, safe)
    if (method === 'eth_getStorageAt') this.accounts.add(getTarget(params))
    const answer = this.reader.request({ method, params, isNeeded })
    if (namesSafe) answer.then((result) => this.noteContracts(safe, result)).catch(() => {})
    return answer
  }

  /** The addresses in what was read of each Safe: its implementation, fallback handler, guard, modules, tokens */
  private readonly contracts = new Map<string, Set<string>>()

  private noteContracts(safe: string, result: unknown) {
    if (typeof result !== 'string') return
    const known = this.contracts.get(safe) ?? new Set()
    this.contracts.set(safe, known)
    for (const word of result.slice(2).match(/.{64}/g) ?? []) {
      if (/^0{24}(?!0{24})/.test(word)) known.add(word.slice(24).toLowerCase())
    }
  }

  /**
   * Whether a read that does not name the Safe is of a contract that it uses. One of any other contract, as of a token
   * whose address is typed into a form, can fail for itself. The code of what a Safe uses is not asked about here: the
   * worker takes it from the snapshot
   */
  private isOfSafe(method: string, params: unknown[], safe: string | undefined): boolean {
    if (this.safe && getTarget(params) === this.safe) return true
    if (OF_ANY_ACCOUNT.includes(method)) return false
    // While none is open, one is being looked for, to be added, and nothing else is shown that could change
    if (!safe) return true
    const address = getTarget(params)
    return !!address && !!this.contracts.get(safe)?.has(address.slice(2))
  }
}
