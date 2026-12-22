import { useEffect, useState } from 'react'
import { formatUnits } from 'ethers/lib/utils'
import type { TokenItem } from '@/hooks/loadables/useLoadBalances'
import useSwarmProvider from '@/hooks/useSwarmProvider'
import type { SwarmProvider } from '@/services/ethswarm/provider'
import type { TokenPrice } from '@/services/ethswarm/prices'

/** By token address. Null: it has no price, or it could not be read. Missing: it is still being read */
type Prices = Record<string, TokenPrice | null>

export type Holding = {
  price: TokenPrice
  value: number
  /** Worth more than all there is to sell it for in its Uniswap pool, so the value is on paper only */
  isUnsellable: boolean
}

/** Undefined while the price is being read, null where there is none */
export const getHolding = ({ tokenInfo, balance }: TokenItem, prices: Prices): Holding | null | undefined => {
  const price = prices[tokenInfo.address]
  if (!price) return price

  const value = Number(formatUnits(balance, tokenInfo.decimals)) * price.usd
  return { price, value, isUnsellable: price.depth !== undefined && value > price.depth }
}

/** On mainnet, the USD prices of the tokens that are held, each shown as soon as it is read. Undefined elsewhere */
const useSwarmPrices = (items: TokenItem[]): Prices | undefined => {
  const provider = useSwarmProvider()
  const [found, setFound] = useState<{ provider: SwarmProvider; prices: Prices }>()

  useEffect(() => {
    if (!provider) return

    let isCurrent = true
    const add = (address: string, price: TokenPrice | null) => {
      if (!isCurrent) return
      setFound((last) => ({
        provider,
        prices: { ...(last?.provider === provider ? last.prices : {}), [address]: price },
      }))
    }

    // The provider keeps the answers, so asking for all of them again costs nothing
    items.forEach(({ tokenInfo: { address, decimals }, balance }) => {
      // Ether and custom tokens are listed at a balance of zero too
      if (balance === '0') return
      provider.prices.getPrice(address, decimals).then(
        (price) => add(address, price ?? null),
        () => add(address, null),
      )
    })

    return () => {
      isCurrent = false
    }
  }, [provider, items])

  if (!provider) return
  return found?.provider === provider ? found.prices : {}
}

export default useSwarmPrices
