import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { DataDecoded } from '@safe-global/safe-gateway-typescript-sdk'
import { useMultiWeb3ReadOnly } from '@/hooks/wallets/web3'
import useSafeInfo from '@/hooks/useSafeInfo'
import { useAppSelector } from '@/store'
import { selectCustomCollectiblesByChain } from '@/store/customCollectiblesSlice'
import { useTokens } from '@/hooks/useTokens'
import { SwarmProvider } from '@/services/ethswarm/provider'
import type { HistoryLoader, HistoryState } from '@/services/ethswarm/historyLoader'
import { getHistoryLoader } from '@/services/ethswarm/historyStore'
import { type GetToken, getKnownToken, toDetailedTransaction, type TokenMeta } from '@/services/ethswarm/historyTx'
import { FINAL_FOR_CALL, type SwarmReadError } from '@/services/ethswarm/reader'
import { CALLS, decodeText, decodeUint } from '@/services/ethswarm/tokenCalls'
import { decodeCall } from '@/services/tx/decodeCall'
import type { DetailedTransaction } from '@/utils/transaction-guards'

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

/** Also of the calls in a batch */
const isDecoded = (decoded?: DataDecoded): boolean =>
  !!decoded &&
  !decoded.parameters?.some(({ valueDecoded }) =>
    valueDecoded?.some(({ data, dataDecoded }) => !!data && data !== '0x' && !isDecoded(dataDecoded)),
  )

const decodings = new Map<string, Promise<DataDecoded | undefined>>()
const decodeOnce = (data: string) => {
  const known = decodings.get(data)
  if (known) return known

  const decoding = decodeCall(data)
  decodings.set(data, decoding)
  // Maybe only because the file with the signatures did not arrive: the next visit tries again
  decoding.then((result) => {
    if (!isDecoded(result)) decodings.delete(data)
  })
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
/** Apart for the NFTs of a contract, as it may be an ERC-20 token as well, and only that has decimals */
const onChainKey = (address: string, isErc20: boolean) => `${metaKey(address)}${isErc20 ? '' : ':nft'}`

/** Before a token is asked again that the node did not answer for, in ms */
const TOKEN_RETRY_DELAY = 30_000

/** What a token calls itself. Undefined for an ERC-20 token without decimals, whose amounts say nothing */
const readTokenMeta = async (provider: SwarmProvider, address: string, isErc20: boolean) => {
  const read = async <T>(data: string, decode: (output: string) => T): Promise<T | undefined> => {
    try {
      return decode(await provider.tryCall(address, data))
    } catch (e) {
      // Its contract does not answer, which stays so
      if (FINAL_FOR_CALL.includes((e as SwarmReadError).code)) return
      throw e
    }
  }
  const [symbol, name, decimals] = await Promise.all([
    read(CALLS.symbol, decodeText),
    read(CALLS.name, decodeText),
    isErc20 ? read(CALLS.decimals, decodeUint) : undefined,
  ])
  if (!isErc20) return { symbol, name, isTrusted: false }
  if (decimals === undefined || decimals > BigInt(255)) return
  return { symbol, name, decimals: Number(decimals), isTrusted: false }
}

/** Names and decimals of the tokens that moved: from the user's token list and collections, else from the token's contract. */
const useTokenMeta = (state?: HistoryState): GetToken => {
  const provider: unknown = useMultiWeb3ReadOnly()
  const tokens = useTokens()
  const { chainId } = useSafeInfo().safe
  const collections = useAppSelector((state) => selectCustomCollectiblesByChain(state, chainId))
  const [onChain, setOnChain] = useState<Record<string, TokenMeta | undefined>>({})

  const listed = useMemo(
    () =>
      Object.fromEntries<TokenMeta>(
        [...collections, ...(tokens ?? [])].map((token) => [metaKey(token.address), { ...token, isTrusted: true }]),
      ),
    [tokens, collections],
  )

  // One after the other, so that they do not hold up the history itself
  const next = useMemo(() => {
    for (const transfer of (state?.items ?? []).flatMap(({ transfers }) => transfers)) {
      if (transfer.type === 'eth') continue
      const key = metaKey(transfer.token)
      const isErc20 = transfer.type === 'erc20'
      // A collection has no decimals, but its contract may be an ERC-20 token as well
      const isListed = listed[key] && (!isErc20 || listed[key].decimals !== undefined)
      if (!isListed && !getKnownToken(key) && !(onChainKey(key, isErc20) in onChain)) return transfer
    }
  }, [state?.items, listed, onChain])

  const address = next?.token
  const isErc20 = next?.type === 'erc20'
  useEffect(() => {
    if (!address || !(provider instanceof SwarmProvider)) return
    let isCurrent = true
    const key = onChainKey(address, isErc20)
    readTokenMeta(provider, address, isErc20).then(
      (info) => {
        if (isCurrent) setOnChain((prev) => ({ ...prev, [key]: info }))
      },
      () => {
        if (!isCurrent) return
        // The others first
        setOnChain((prev) => ({ ...prev, [key]: undefined }))
        setTimeout(() => setOnChain(({ [key]: _, ...others }) => others), TOKEN_RETRY_DELAY)
      },
    )
    return () => {
      isCurrent = false
    }
  }, [provider, address, isErc20])

  return useCallback(
    (token) => {
      const key = metaKey(token)
      const found = getKnownToken(key) ?? onChain[onChainKey(key, true)] ?? onChain[onChainKey(key, false)]
      return listed[key] ? { ...listed[key], decimals: listed[key].decimals ?? found?.decimals } : found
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
        try {
          return toDetailedTransaction(safeAddress, item, getToken, data ? decoded[data] : undefined)
        } catch {
          // Names and parameters come from a database that anyone can add to: one odd call must not take the list away
          return toDetailedTransaction(safeAddress, item, getToken)
        }
      }),
    [state?.items, safeAddress, getToken, decoded],
  )
}
