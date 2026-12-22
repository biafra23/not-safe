import { StaticJsonRpcProvider } from '@ethersproject/providers'
import type { SwarmReader } from './reader'

/** An ethers 5 provider for Ethereum mainnet that asks a SwarmReader instead of an RPC node. */
export class SwarmProvider extends StaticJsonRpcProvider {
  constructor(private readonly reader: SwarmReader) {
    // The URL is never contacted: `send` is the only way out of a JsonRpcProvider, and it is replaced
    super('http://swarm.invalid', 1)
    // An ENS name may point to a web gateway (EIP-3668), which is neither verified nor on Swarm
    this.disableCcipRead = true
  }

  get base() {
    return this.reader.base
  }

  get history() {
    return this.reader.history
  }

  tryCall(to: string, data: string) {
    return this.reader.tryCall(to, data)
  }

  newestAccount(address: string) {
    return this.reader.newestAccount(address)
  }

  send(method: string, params: Array<unknown>): Promise<any> {
    return this.reader.request({ method, params })
  }
}
