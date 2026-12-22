import { useMemo, useSyncExternalStore } from 'react'
import useSafeInfo from '@/hooks/useSafeInfo'
import { useMultiWeb3ReadOnly } from '@/hooks/wallets/web3'
import { SwarmProvider } from '@/services/ethswarm/provider'
import { TokenFinder, type TokenFinderState } from '@/services/ethswarm/tokenFinder'

/** One for each Safe and node, kept while the app is open, so that nothing is looked for twice */
const finders = new WeakMap<SwarmProvider, Map<string, TokenFinder>>()

const getFinder = (provider: SwarmProvider, safeAddress: string): TokenFinder | undefined => {
  const { base, history } = provider
  if (!history) return

  const known = finders.get(provider) ?? new Map<string, TokenFinder>()
  finders.set(provider, known)
  let finder = known.get(safeAddress)
  if (!finder) {
    finder = new TokenFinder({ base, history, call: (to, data) => provider.tryCall(to, data) }, safeAddress)
    known.set(safeAddress, finder)
  }
  return finder
}

/** Finds the Safe's tokens on Swarm, once it is started. Undefined on the networks that are not read from there */
export const useTokenFinder = (): TokenFinder | undefined => {
  const { safeAddress } = useSafeInfo()
  const provider: unknown = useMultiWeb3ReadOnly()

  return useMemo(
    () => (provider instanceof SwarmProvider && safeAddress ? getFinder(provider, safeAddress) : undefined),
    [provider, safeAddress],
  )
}

const subscribeToNothing = () => () => {}
const getNothing = () => undefined

/** What was found so far. This only watches: the pages that show it start the search */
export const useFoundTokens = (): TokenFinderState | undefined => {
  const finder = useTokenFinder()
  return useSyncExternalStore<TokenFinderState | undefined>(
    finder?.subscribe ?? subscribeToNothing,
    finder?.getState ?? getNothing,
    getNothing,
  )
}
