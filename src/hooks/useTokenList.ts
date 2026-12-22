import { useEffect, useState } from 'react'
import { type TokenInfo, type TokenList } from '@uniswap/token-lists'
import { SAFE_TOKEN_ADDRESSES } from '@/config/constants'
import { useCurrentChain } from '@/hooks/useChains'
import { Errors, logError } from '@/services/exceptions'
import { getAddress, isAddress } from 'ethers/lib/utils'

// The Uniswap list that ships with the app, so that no server is asked for it. It is as old as the
// @uniswap/default-token-list version in package.json.
export const BUNDLED_TOKEN_LIST = 'bundled:uniswap'

const safeToken = {
  chainId: 1,
  address: SAFE_TOKEN_ADDRESSES['1'],
  name: 'Safe Token',
  symbol: 'SAFE',
  decimals: 18,
  logoURI: `https://safe-transaction-assets.safe.global/tokens/logos/${SAFE_TOKEN_ADDRESSES['1']}.png`,
}
const safeTokenAddress = getAddress(safeToken.address)

const loadTokens = async (tokenListURI: string): Promise<TokenInfo[]> => {
  if (tokenListURI === BUNDLED_TOKEN_LIST) {
    // A chunk of its own, loaded only when the list is selected. Do not destructure the import:
    // webpack then takes the list for unused and builds an empty chunk.
    const list = await import('@uniswap/default-token-list')
    return (list.default as TokenList).tokens
  }

  const response = await fetch(tokenListURI)
  if (!response.ok) throw new Error(await response.text())

  const { tokens }: TokenList = await response.json()
  return tokens
}

export function useTokenList(
  tokenListURI: string | undefined,
  isTokenListEnabled: boolean,
): Array<TokenInfo> | undefined {
  const chain = useCurrentChain()

  const [tokenList, setTokenList] = useState<Array<TokenInfo>>()

  useEffect(() => {
    if (!chain || !isTokenListEnabled || !tokenListURI) {
      setTokenList(undefined)
      return
    }

    const chainId = parseInt(chain.chainId)
    let isCurrent = true

    loadTokens(tokenListURI)
      .then((tokens) => {
        if (!isCurrent) return

        const tokenList = tokens
          .filter((token) => {
            if (token.chainId !== chainId) return false
            if (!isAddress(token.address)) return false

            return getAddress(token.address) !== safeTokenAddress
          })
          .map((token) => {
            return {
              ...token,
              address: getAddress(token.address),
            }
          })

        if (chainId === 1) tokenList.push(safeToken)

        setTokenList(tokenList)
      })
      .catch((err) => {
        if (!isCurrent) return

        logError(Errors._601, err.message)
        setTokenList(undefined)
      })

    // A slow list must not replace the one selected after it
    return () => {
      isCurrent = false
    }
  }, [tokenListURI, chain, isTokenListEnabled])

  return tokenList
}
