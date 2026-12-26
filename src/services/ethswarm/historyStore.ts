import type { SafeInfo } from '@safe-global/safe-gateway-typescript-sdk'
import { getSafeContract } from '@/utils/safe-versions'
import { HistoryLoader } from './historyLoader'
import type { SwarmProvider } from './provider'

const loaders = new WeakMap<SwarmProvider, Map<string, HistoryLoader>>()

/** One per Safe for as long as the app is connected to a node, so that nothing is read or verified twice. */
export const getHistoryLoader = (
  provider: SwarmProvider,
  safeAddress: string,
  version: SafeInfo['version'],
): HistoryLoader | undefined => {
  const { history } = provider
  if (!history || !version) return

  let ofProvider = loaders.get(provider)
  if (!ofProvider) loaders.set(provider, (ofProvider = new Map()))

  let loader = ofProvider.get(safeAddress)
  if (!loader) {
    loader = new HistoryLoader(history, () => provider.base, {
      address: safeAddress,
      version,
      chainId: provider.network.chainId.toString(),
      getNonce: async () => {
        const contract = getSafeContract(safeAddress, version, provider)
        if (!contract) throw new Error(`Safes of version ${version} are not supported`)
        return (await contract.nonce()).toNumber()
      },
    })
    ofProvider.set(safeAddress, loader)
  }
  return loader
}

/** After the provider went to a newer block */
export const updateHistory = (provider: SwarmProvider, safeAddress: string) =>
  loaders.get(provider)?.get(safeAddress)?.update()
