import { useMemo, useSyncExternalStore } from 'react'
import useSafeAddress from '@/hooks/useSafeAddress'
import { useWeb3ReadOnly } from '@/hooks/wallets/web3'
import type { NewestAccount, SwarmBase } from '@/services/ethswarm/client'
import { getNewestAccountPoll } from '@/services/ethswarm/newestAccountPoll'
import { SwarmProvider } from '@/services/ethswarm/provider'

const subscribeToNothing = () => () => {}
const getNothing = () => undefined

/**
 * On mainnet, where the state had to be read at the older block, the Safe's account at a newer one, if the Swarm node
 * has it. Undefined until that is known, and where the state is of the newest block itself. The same for all who use it.
 */
const useNewestAccount = (): { base: SwarmBase; newest?: NewestAccount } | undefined => {
  const safeAddress = useSafeAddress()
  const web3: unknown = useWeb3ReadOnly()
  const provider = web3 instanceof SwarmProvider ? web3 : undefined

  const poll = useMemo(
    () => (provider?.base.snapshotReason && safeAddress ? getNewestAccountPoll(provider, safeAddress) : undefined),
    [provider, safeAddress],
  )
  const answer = useSyncExternalStore(poll?.subscribe ?? subscribeToNothing, poll?.getAnswer ?? getNothing, getNothing)

  return provider && answer && { base: provider.base, newest: answer.account }
}

export default useNewestAccount
