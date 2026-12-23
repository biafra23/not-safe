import { useEffect, useState } from 'react'
import useAsync from '@/hooks/useAsync'
import useSafeAddress from '@/hooks/useSafeAddress'
import { useWeb3ReadOnly } from '@/hooks/wallets/web3'
import type { NewestAccount, SwarmBase } from '@/services/ethswarm/client'
import { SwarmProvider } from '@/services/ethswarm/provider'

/** Before a node without an account near the head is asked again, in ms */
const RETRY_DELAY = 60_000

/**
 * On mainnet, the Safe's account at a newer block than the rest of the state is from, where the Swarm node has it.
 * Undefined until that is known.
 */
const useNewestAccount = (): { base: SwarmBase; newest?: NewestAccount } | undefined => {
  const safeAddress = useSafeAddress()
  const web3: unknown = useWeb3ReadOnly()
  const provider = web3 instanceof SwarmProvider ? web3 : undefined

  const [attempt, setAttempt] = useState(0)

  const [answer] = useAsync(
    async () => {
      if (!provider || !safeAddress) return
      return { provider, safeAddress, account: await provider.newestAccount(safeAddress).catch(() => undefined) }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [provider, safeAddress, attempt],
    // The last answer stays while it is asked again
    false,
  )

  useEffect(() => {
    if (!answer || (answer.account && !answer.account.behind)) return
    const timer = setTimeout(() => setAttempt((prev) => prev + 1), RETRY_DELAY)
    return () => clearTimeout(timer)
  }, [answer])

  // Not that of the Safe or the node shown before
  if (!provider || answer?.provider !== provider || answer.safeAddress !== safeAddress) return
  return { base: provider.base, newest: answer.account }
}

export default useNewestAccount
