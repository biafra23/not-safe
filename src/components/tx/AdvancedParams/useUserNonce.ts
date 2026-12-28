import useAsync from '@/hooks/useAsync'
import useWallet from '@/hooks/wallets/useWallet'
import { getUserNonce } from '@/hooks/wallets/web3'
import useChainId from '@/hooks/useChainId'
import { isSwarmChain } from '@/services/ethswarm'

const useUserNonce = (): number | undefined => {
  const wallet = useWallet()
  const isSwarm = isSwarmChain(useChainId())

  const [userNonce] = useAsync<number>(() => {
    // Swarm does not know what the wallet has sent just now, but the wallet does
    if (!wallet || isSwarm) return
    return getUserNonce(wallet.address)
  }, [wallet, isSwarm])

  return userNonce
}

export default useUserNonce
