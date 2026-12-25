import { StaticJsonRpcProvider } from '@ethersproject/providers'
import { ens_normalize as ensNormalize } from '@adraffy/ens-normalize'
import { getAddress, isAddress } from 'ethers/lib/utils'
import { SwarmPrices } from './prices'
import type { SwarmReader } from './reader'

const MAX_APP_ANSWERS = 200

/** Read of the wallet and of addresses in forms too */
const OF_ANY_ACCOUNT = ['eth_getCode', 'eth_getBalance', 'eth_getTransactionCount']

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

  /** `getSafeAddress`: the Safe that is open */
  constructor(private readonly reader: SwarmReader, private readonly getSafeAddress?: () => string | undefined) {
    // The URL is never contacted: `send` is the only way out of a JsonRpcProvider, and it is replaced
    super('http://swarm.invalid', 1)
    // An ENS name may point to a web gateway (EIP-3668), which is neither verified nor on Swarm
    this.disableCcipRead = true
    this.prices = new SwarmPrices(reader)
  }

  get base() {
    return this.reader.base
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

    const address = await this.reader.ens({ name: ensNormalize(name) })
    return address ? getAddress(address) : null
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
    const answer = this.reader.request({ method, params, isNeeded: namesSafe || this.isOfSafe(method, params, safe) })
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
  private isOfSafe(method: string, [target]: unknown[], safe: string | undefined): boolean {
    if (OF_ANY_ACCOUNT.includes(method)) return false
    // While none is open, one is being looked for, to be added, and nothing else is shown that could change
    if (!safe) return true
    const address = typeof target === 'string' ? target : (target as { to?: string } | undefined)?.to
    return !!address && !!this.contracts.get(safe)?.has(address.slice(2).toLowerCase())
  }
}
