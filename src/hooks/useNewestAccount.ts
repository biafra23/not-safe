import { useEffect, useRef, useState } from 'react'
import useAsync from '@/hooks/useAsync'
import useSafeAddress from '@/hooks/useSafeAddress'
import { useWeb3ReadOnly } from '@/hooks/wallets/web3'
import type { NewestAccount, SwarmBase } from '@/services/ethswarm/client'
import { SwarmProvider } from '@/services/ethswarm/provider'

/** Before a node without an account near the head is asked again, in ms. Twice as long each time it has no newer one, as it is a long search */
const RETRY_DELAY = 60_000
const MAX_RETRY_DELAY = 5 * 60_000

type Answer = { provider: SwarmProvider; safeAddress: string; account?: NewestAccount }

/**
 * On mainnet, the Safe's account at a newer block than the rest of the state is from, where the Swarm node has it.
 * Undefined until that is known.
 */
const useNewestAccount = (): { base: SwarmBase; newest?: NewestAccount } | undefined => {
  const safeAddress = useSafeAddress()
  const web3: unknown = useWeb3ReadOnly()
  const provider = web3 instanceof SwarmProvider ? web3 : undefined

  const [attempt, setAttempt] = useState(0)

  const last = useRef<Answer>()
  const delay = useRef(RETRY_DELAY)

  const [answer] = useAsync(
    async (): Promise<Answer | undefined> => {
      if (!provider || !safeAddress) return
      return { provider, safeAddress, account: await provider.newestAccount(safeAddress).catch(() => undefined) }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [provider, safeAddress, attempt],
    // The last answer stays while it is asked again
    false,
  )

  useEffect(() => {
    const previous = last.current
    const isSame = previous?.provider === answer?.provider && previous?.safeAddress === answer?.safeAddress
    const isNews = !isSame || previous?.account?.block !== answer?.account?.block
    delay.current = isNews ? RETRY_DELAY : Math.min(delay.current * 2, MAX_RETRY_DELAY)
    last.current = answer
    if (!answer || (answer.account && !answer.account.behind)) return
    const ask = () => {
      // A page in the background waits until it is looked at, and then begins anew
      if (document.hidden) {
        last.current = undefined
        return
      }
      document.removeEventListener('visibilitychange', ask)
      setAttempt((prev) => prev + 1)
    }
    const timer = setTimeout(() => {
      document.addEventListener('visibilitychange', ask)
      ask()
    }, delay.current)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', ask)
    }
  }, [answer])

  // Not that of the Safe or the node shown before
  if (!provider || answer?.provider !== provider || answer.safeAddress !== safeAddress) return
  return { base: provider.base, newest: answer.account }
}

export default useNewestAccount
