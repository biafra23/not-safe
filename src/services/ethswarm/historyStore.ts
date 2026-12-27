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

  // How it hashes changes with an upgrade
  const key = `${safeAddress}:${version}`
  let loader = ofProvider.get(key)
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
    ofProvider.set(key, loader)
  }
  return loader
}

/** After the provider went to a newer block */
export const updateHistory = (provider: SwarmProvider, safeAddress: string) => {
  loaders.get(provider)?.forEach((loader, key) => {
    if (key.startsWith(`${safeAddress}:`)) loader.update()
  })
}
