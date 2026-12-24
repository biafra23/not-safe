import { useEffect, useRef, useState } from 'react'
import useAsync from '@/hooks/useAsync'
import useSafeAddress from '@/hooks/useSafeAddress'
import { useWeb3ReadOnly } from '@/hooks/wallets/web3'
import type { NewestAccount, SwarmBase } from '@/services/ethswarm/client'
import { SwarmProvider } from '@/services/ethswarm/provider'

/** Before a node without an account near the head is asked again, in ms. Twice as long each time, as it is a long search */
const RETRY_DELAY = 60_000
const MAX_RETRY_DELAY = 15 * 60_000

type Answer = { provider: SwarmProvider; safeAddress: string; account?: NewestAccount; readAt: number; tries: number }

/** An account that is proven stays when a later read finds none or an older one. It is further behind by then */
const keepNewer = (previous: Answer, account?: NewestAccount): NewestAccount | undefined => {
  const known = previous.account
  if (!known || (account && account.block >= known.block)) return account
  return { ...known, behind: (known.behind ?? 0) + Math.round((Date.now() - previous.readAt) / 1000) }
}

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

  const [answer] = useAsync(
    async (): Promise<Answer | undefined> => {
      if (!provider || !safeAddress) return
      const account = await provider.newestAccount(safeAddress).catch(() => undefined)
      const previous = last.current
      const isSame = previous?.provider === provider && previous.safeAddress === safeAddress
      return {
        ...{ provider, safeAddress, readAt: Date.now() },
        account: isSame ? keepNewer(previous, account) : account,
        tries: isSame ? previous.tries + 1 : 0,
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [provider, safeAddress, attempt],
    // The last answer stays while it is asked again
    false,
  )

  useEffect(() => {
    last.current = answer
    if (!answer || (answer.account && !answer.account.behind)) return
    const ask = () => {
      // A page in the background waits until it is looked at
      if (document.hidden) return
      document.removeEventListener('visibilitychange', ask)
      setAttempt((prev) => prev + 1)
    }
    const timer = setTimeout(() => {
      document.addEventListener('visibilitychange', ask)
      ask()
    }, Math.min(RETRY_DELAY * 2 ** answer.tries, MAX_RETRY_DELAY))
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
