import { type JsonRpcProvider, Web3Provider } from '@ethersproject/providers'
import type { EIP1193Provider } from '@web3-onboard/core'
import { hexValue } from 'ethers/lib/utils'

/** What only the wallet can do. It estimates the gas too, as that takes a node that can run any transaction */
const OF_WALLET =
  /^(eth_accounts|eth_requestAccounts|eth_sendTransaction|eth_estimateGas|eth_sign\w*|personal_sign|wallet_\w+)$/

/** Signs and sends through the wallet. All that is read, such as the Safe's nonce and owners, comes from Swarm */
export class SwarmWalletProvider extends Web3Provider {
  constructor(private readonly wallet: EIP1193Provider, private readonly swarm: JsonRpcProvider) {
    super(wallet as ConstructorParameters<typeof Web3Provider>[0])
  }

  async send(method: string, params: Array<any>): Promise<any> {
    if (!OF_WALLET.test(method)) return this.swarm.send(method, params)
    // Its own answer: a transaction does not name its network, and the user can switch it at any time
    if (method === 'eth_sendTransaction' || method === 'eth_estimateGas') {
      const chainId = await this.wallet.request({ method: 'eth_chainId' })
      if (Number(chainId) !== 1) throw new Error('Wallet connected to wrong chain.')
    }
    return super.send(method, params)
  }
}

/** Onboard does not know the network (see `createOnboard`), so the wallet is asked itself */
export const switchToSwarmChain = (wallet: EIP1193Provider, chainId: string): Promise<unknown> =>
  wallet.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: hexValue(Number(chainId)) }] })
