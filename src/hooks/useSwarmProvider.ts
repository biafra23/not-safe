import { useWeb3ReadOnly } from '@/hooks/wallets/web3'
import { SwarmProvider } from '@/services/ethswarm/provider'
import { useFreedomSource } from '@/services/ethswarm/status'

/**
 * On mainnet, the provider that reads from Swarm, for what the page can do without: names and prices. Undefined where
 * Freedom Browser's own node is read from and the user has not connected the site: it allows 120 reads a minute then,
 * and these would use them up.
 */
const useSwarmProvider = (): SwarmProvider | undefined => {
  const web3: unknown = useWeb3ReadOnly()
  const freedom = useFreedomSource()

  return web3 instanceof SwarmProvider && (!freedom || freedom.connected) ? web3 : undefined
}

export default useSwarmProvider
