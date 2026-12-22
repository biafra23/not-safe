import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { type DataDecoded, TokenType } from '@safe-global/safe-gateway-typescript-sdk'
import { useMultiWeb3ReadOnly } from '@/hooks/wallets/web3'
import useSafeInfo from '@/hooks/useSafeInfo'
import { useTokens } from '@/hooks/useTokens'
import { SwarmProvider } from '@/services/ethswarm/provider'
import type { HistoryLoader, HistoryState } from '@/services/ethswarm/historyLoader'
import { getHistoryLoader } from '@/services/ethswarm/historyStore'
import { type GetToken, isKnownToken, toDetailedTransaction, type TokenMeta } from '@/services/ethswarm/historyTx'
import { decodeCall } from '@/services/tx/decodeCall'
import type { DetailedTransaction } from '@/utils/transaction-guards'
import { getERC20TokenInfoOnChain, getERC721TokenInfoOnChain } from '@/utils/tokens'

const subscribeToNothing = () => () => {}
const getNothing = () => undefined

/**
 * The history of the open Safe as read from Swarm so far, or undefined where it is not read from there. It is that of
 * `safeAddress`: the address in the URL changes before the open Safe does.
 */
export const useSwarmHistoryState = (): { safeAddress: string; loader?: HistoryLoader; state?: HistoryState } => {
  const provider: unknown = useMultiWeb3ReadOnly()
  const { safe, safeAddress } = useSafeInfo()

  const loader = useMemo(
    () =>
      provider instanceof SwarmProvider && safeAddress
        ? getHistoryLoader(provider, safeAddress, safe.version)
        : undefined,
    [provider, safeAddress, safe.version],
  )
  const getState = loader?.getState ?? getNothing
  const state = useSyncExternalStore(loader?.subscribe ?? subscribeToNothing, getState, getState)
  return { safeAddress, loader, state }
}

const decodings = new Map<string, Promise<DataDecoded | undefined>>()
const decodeOnce = (data: string) => {
  const decoding = decodings.get(data) ?? decodeCall(data)
  decodings.set(data, decoding)
  return decoding
}

/** By data, as its decoding never changes */
const useDecodedCalls = (state?: HistoryState): Record<string, DataDecoded | undefined> => {
  const [decoded, setDecoded] = useState<Record<string, DataDecoded | undefined>>({})

  useEffect(() => {
    let isCurrent = true
    for (const item of state?.items ?? []) {
      const data = item.kind === 'execution' ? item.call?.safeTx?.data : undefined
      if (!data || data in decoded) continue
      decodeOnce(data).then((result) => {
        if (isCurrent) setDecoded((prev) => (data in prev ? prev : { ...prev, [data]: result }))
      })
    }
    return () => {
      isCurrent = false
    }
  }, [state?.items, decoded])

  return decoded
}

const metaKey = (address: string) => address.toLowerCase()

/** Names and decimals of the tokens that moved: from the user's token list, else from the token's contract. */
const useTokenMeta = (state?: HistoryState): GetToken => {
  const tokens = useTokens()
  const [onChain, setOnChain] = useState<Record<string, TokenMeta | undefined>>({})

  const listed = useMemo(
    () => Object.fromEntries((tokens ?? []).map((token) => [metaKey(token.address), { ...token, isTrusted: true }])),
    [tokens],
  )

  // One after the other, so that they do not hold up the history itself
  const next = useMemo(() => {
    for (const transfer of (state?.items ?? []).flatMap(({ transfers }) => transfers)) {
      if (transfer.type === 'eth') continue
      const key = metaKey(transfer.token)
      if (!listed[key] && !(key in onChain)) return transfer
    }
  }, [state?.items, listed, onChain])

  const address = next?.token
  const isErc20 = next?.type === TokenType.ERC20.toLowerCase()
  useEffect(() => {
    if (!address) return
    let isCurrent = true
    const read: Promise<Omit<TokenMeta, 'isTrusted'> | undefined> = isErc20
      ? getERC20TokenInfoOnChain(address)
      : getERC721TokenInfoOnChain(address)
    read
      .catch(() => undefined)
      .then((info) => {
        if (isCurrent) setOnChain((prev) => ({ ...prev, [metaKey(address)]: info && { ...info, isTrusted: false } }))
      })
    return () => {
      isCurrent = false
    }
  }, [address, isErc20])

  return useCallback(
    (token) => {
      const key = metaKey(token)
      return listed[key] ?? (onChain[key] && { ...onChain[key], isTrusted: isKnownToken(token) })
    },
    [listed, onChain],
  )
}

/** The transactions of the open Safe, newest first, as the app's components take them. */
export const useSwarmTransactions = (state?: HistoryState): DetailedTransaction[] => {
  const { safeAddress } = useSafeInfo()
  const decoded = useDecodedCalls(state)
  const getToken = useTokenMeta(state)

  return useMemo(
    () =>
      (state?.items ?? []).map((item) => {
        const data = item.kind === 'execution' ? item.call?.safeTx?.data : undefined
        return toDetailedTransaction(safeAddress, item, getToken, data ? decoded[data] : undefined)
      }),
    [state?.items, safeAddress, getToken, decoded],
  )
}
