import { useEffect, useMemo } from 'react'
import { type TokenInfo, TokenType } from '@safe-global/safe-gateway-typescript-sdk'
import useAsync, { type AsyncResult } from '../useAsync'
import { Errors, logError } from '@/services/exceptions'
import useSafeInfo from '../useSafeInfo'
import { getERC20Balance } from '@/utils/tokens'
import { constants } from 'ethers'
import { useTokens } from '@/hooks/useTokens'
import { useMultiWeb3ReadOnly } from '@/hooks/wallets/web3'
import useIntervalCounter from '@/hooks/useIntervalCounter'
import { POLLING_INTERVAL } from '@/config/constants'
import { shortenAddress } from '@/utils/formatters'
import { getAddress } from 'ethers/lib/utils'
import { useFoundTokens, useNamedContracts } from '@/hooks/useTokenFinder'
import { SwarmProvider } from '@/services/ethswarm/provider'
import { useAssetsBlock } from '@/services/ethswarm/status'
import { type FoundToken, isTrusted } from '@/services/ethswarm/tokenFinder'

export type TokenItem = {
  tokenInfo: TokenInfo
  balance: string
  fiatBalance: string
  fiatConversion: string
  custom?: boolean
  /** On mainnet, what came in less what went out after the block that `balance` is from */
  change?: string
}

const isTokenItem = (item: TokenItem | undefined): item is TokenItem => {
  return !!item
}

/**
 * Adds the tokens found on Swarm, but no likely spam: those that are trusted or on the user's token list. One the user
 * has added is there already, whatever it is
 */
export const addFoundTokens = (items: TokenItem[], found: FoundToken[], list: string[] = []): TokenItem[] => {
  const onList = new Set(list.map((address) => address.toLowerCase()))
  const byAddress = new Map(found.map((token) => [token.address, token]))
  const getChange = (token?: FoundToken) => (token?.change ? token.change.toString() : undefined)

  const listed = items.map((item) => {
    const token = byAddress.get(item.tokenInfo.address.toLowerCase())
    byAddress.delete(item.tokenInfo.address.toLowerCase())
    if (!token) return item
    // It would come back at once when it is hidden
    return { ...item, custom: item.custom && !isTrusted(token), change: getChange(token) }
  })

  const added = Array.from(byAddress.values())
    .filter((token) => isTrusted(token) || onList.has(token.address))
    .map((token) => ({
      tokenInfo: {
        type: TokenType.ERC20,
        address: getAddress(token.address),
        decimals: token.decimals,
        logoUri: '',
        name: token.name || token.symbol || shortenAddress(getAddress(token.address)),
        symbol: token.symbol,
      },
      balance: token.balance.toString(),
      fiatBalance: '',
      fiatConversion: '',
      custom: false,
      change: getChange(token),
    }))

  return listed.concat(added)
}

export const useLoadBalances = (): AsyncResult<Array<TokenItem>> => {
  const [pollCount, resetPolling] = useIntervalCounter(POLLING_INTERVAL)
  const { safeAddress } = useSafeInfo()
  const web3ReadOnly = useMultiWeb3ReadOnly()

  const assetsBlock = useAssetsBlock()
  const tokens = useTokens()
  const contracts = useNamedContracts()
  // A text, so that the balances are not read anew for each contract that is no token here
  const named = useMemo(
    () =>
      (tokens ?? [])
        .map(({ address }) => address.toLowerCase())
        .filter((address) => contracts?.includes(address))
        .join(),
    [tokens, contracts],
  )

  const [data, error, loading] = useAsync<Array<TokenItem> | undefined>(
    async () => {
      if (!safeAddress || !tokens || !web3ReadOnly) return

      const balances = await Promise.all(
        tokens.map(async (token) => {
          try {
            // The balance of a listed token counts only if there is one, and few are ever held. Those received since
            // are found by their transfers, or have another event that names the Safe
            const isListed = token.address !== constants.AddressZero && !token.extensions?.custom
            const web3: unknown = web3ReadOnly
            const isNamed = named.includes(token.address.toLowerCase())
            if (isListed && !isNamed && web3 instanceof SwarmProvider) {
              if (await web3.hadNone(token.address, safeAddress)) return
            }

            let balance = await getERC20Balance(web3ReadOnly, token.address, safeAddress)
            return {
              token,
              balance,
            }
          } catch (_error) {
            return
          }
        }),
      )

      return balances
        .map((entry) => {
          if (!entry) return
          const { token, balance } = entry

          if (token.address !== constants.AddressZero && !token.extensions?.custom && balance.isZero()) {
            return
          }

          return {
            tokenInfo: {
              type: token.address === constants.AddressZero ? TokenType.NATIVE_TOKEN : TokenType.ERC20,
              address: token.address,
              decimals: token.decimals,
              logoUri: token.logoURI,
              name: token.name,
              symbol: token.symbol,
            },
            balance: balance?.toString() ?? '0',
            fiatBalance: '',
            fiatConversion: '',
            custom: token.extensions?.custom ?? false,
          } as TokenItem
        })
        .filter(isTokenItem)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pollCount, safeAddress, tokens, web3ReadOnly, named, assetsBlock],
    false,
  )

  useEffect(() => {
    resetPolling()
  }, [resetPolling, safeAddress, tokens])

  // Log errors
  useEffect(() => {
    if (error) {
      logError(Errors._601, error.message)
    }
  }, [error])

  const found = useFoundTokens()
  const balances = useMemo(() => {
    if (!data || !found) return data
    return addFoundTokens(
      data,
      found,
      tokens?.map(({ address }) => address),
    )
  }, [data, found, tokens])

  return [balances, error, loading]
}

export default useLoadBalances
