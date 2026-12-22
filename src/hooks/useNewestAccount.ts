import useAsync from '@/hooks/useAsync'
import useSafeAddress from '@/hooks/useSafeAddress'
import { useWeb3ReadOnly } from '@/hooks/wallets/web3'
import type { NewestAccount, SwarmBase } from '@/services/ethswarm/client'
import { SwarmProvider } from '@/services/ethswarm/provider'

/**
 * On mainnet, the Safe's account at a newer block than the rest of the state is from, where the Swarm node has it.
 * Undefined until that is known.
 */
const useNewestAccount = (): { base: SwarmBase; newest?: NewestAccount } | undefined => {
  const safeAddress = useSafeAddress()
  const web3: unknown = useWeb3ReadOnly()
  const provider = web3 instanceof SwarmProvider ? web3 : undefined

  const [newest, error, loading] = useAsync(async () => {
    if (provider && safeAddress) return { safeAddress, account: await provider.newestAccount(safeAddress) }
  }, [provider, safeAddress])

  if (!provider || loading || (!newest && !error)) return
  // Not that of the Safe shown before
  if (newest && newest.safeAddress !== safeAddress) return
  return { base: provider.base, newest: newest?.account }
}

export default useNewestAccount
