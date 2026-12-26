import { useMemo, useSyncExternalStore } from 'react'
import useSafeInfo from '@/hooks/useSafeInfo'
import { useMultiWeb3ReadOnly } from '@/hooks/wallets/web3'
import { SwarmProvider } from '@/services/ethswarm/provider'
import { TokenFinder, type TokenFinderState } from '@/services/ethswarm/tokenFinder'

/** One for each Safe and node, kept while the app is open, so that nothing is looked for twice */
const finders = new WeakMap<SwarmProvider, Map<string, TokenFinder>>()

const getFinder = (provider: SwarmProvider, safeAddress: string): TokenFinder | undefined => {
  const { history } = provider
  if (!history) return

  const known = finders.get(provider) ?? new Map<string, TokenFinder>()
  finders.set(provider, known)
  let finder = known.get(safeAddress)
  if (!finder) {
    const call = (to: string, data: string) => provider.tryCall(to, data)
    const hadNone = (token: string) => provider.hadNone(token, safeAddress)
    const getBalanceBlock = (token: string, data: string) => provider.getBalanceBlock(token, data)
    finder = new TokenFinder(
      { getBase: () => provider.newestAssetsBase, getBalanceBlock, history, call, hadNone },
      safeAddress,
    )
    known.set(safeAddress, finder)
  }
  return finder
}

/** After the provider read the tokens again, or there are newer final blocks */
export const updateFinder = (provider: SwarmProvider, safeAddress: string) =>
  finders.get(provider)?.get(safeAddress)?.update()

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

/** `select` has to give the same object while nothing in it changes, as the state changes with each transaction read */
const useFinderState = <T>(select: (state: TokenFinderState) => T): T | undefined => {
  const finder = useTokenFinder()
  return useSyncExternalStore<T | undefined>(
    finder?.subscribe ?? subscribeToNothing,
    finder ? () => select(finder.getState()) : getNothing,
    getNothing,
  )
}

/** How far the search got. This and the others only watch: the pages that show it start the search */
export const useTokenFinderState = () => useFinderState((state) => state)
export const useFoundTokens = () => useFinderState(({ tokens }) => tokens)
export const useNamedContracts = () => useFinderState(({ named }) => named)
export const useFoundNfts = () => useFinderState(({ nfts }) => nfts)
