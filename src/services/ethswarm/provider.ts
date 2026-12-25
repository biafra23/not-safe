import { StaticJsonRpcProvider } from '@ethersproject/providers'
import { ens_normalize as ensNormalize } from '@adraffy/ens-normalize'
import { getAddress, isAddress } from 'ethers/lib/utils'
import { SwarmPrices } from './prices'
import type { SwarmReader } from './reader'

const MAX_APP_ANSWERS = 200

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
    // Of another account the app reads these for forms and for the wallet, which can do without. The code of the
    // contracts that a Safe needs is no exception: the worker takes it from the snapshot, unless they are newer than that,
    // and then going back to it would not help
    const safe = this.getSafeAddress?.()?.slice(2).toLowerCase()
    const isNeeded = !OF_ANY_ACCOUNT.includes(method) || (!!safe && JSON.stringify(params).toLowerCase().includes(safe))
    return this.reader.request({ method, params, isNeeded })
  }
}
