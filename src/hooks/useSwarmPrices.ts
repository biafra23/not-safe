import { useEffect, useState } from 'react'
import { formatUnits } from 'ethers/lib/utils'
import { isEqual } from 'lodash'
import { POLLING_INTERVAL } from '@/config/constants'
import useIntervalCounter from '@/hooks/useIntervalCounter'
import type { TokenItem } from '@/hooks/loadables/useLoadBalances'
import useSwarmProvider from '@/hooks/useSwarmProvider'
import type { SwarmProvider } from '@/services/ethswarm/provider'
import type { TokenPrice } from '@/services/ethswarm/prices'

/** By token address. Null: it has no price. Missing: it is still being read */
type Prices = Record<string, TokenPrice | null | 'failed'>

export type Holding = {
  price: TokenPrice
  value: number
  /** Its Uniswap pool would pay less than half of the value, or did not say, so the value is on paper only */
  isUnsellable: boolean
}

/** Undefined while the price is being read, null where there is none, and 'failed' where it could not be read */
export const getHolding = (
  { tokenInfo, balance }: TokenItem,
  prices: Prices,
): Holding | null | undefined | 'failed' => {
  const price = prices[tokenInfo.address]
  if (!price || price === 'failed') return price

  const value = Number(formatUnits(balance, tokenInfo.decimals)) * price.usd
  return { price, value, isUnsellable: price.source === 'Uniswap' && (price.proceeds ?? 0) < value / 2 }
}

/** On mainnet, the USD prices of the tokens that are held, each shown as soon as it is read. Undefined elsewhere */
const useSwarmPrices = (items: TokenItem[]): Prices | undefined => {
  const provider = useSwarmProvider()
  const [pollCount] = useIntervalCounter(POLLING_INTERVAL)
  const [found, setFound] = useState<{ provider: SwarmProvider; prices: Prices }>()

  useEffect(() => {
    if (!provider) return

    let isCurrent = true
    const add = (address: string, price: Prices[string]) => {
      if (!isCurrent) return
      setFound((last) => {
        const prices = last?.provider === provider ? last.prices : {}
        // The same object, so that nothing is rendered again
        if (last && isEqual(prices[address], price)) return last
        return { provider, prices: { ...prices, [address]: price } }
      })
    }

    // Asked again with every poll, for the reads that failed. The provider keeps the others, so they cost nothing
    items.forEach(({ tokenInfo: { address, decimals }, balance }) => {
      // Ether and custom tokens are listed at a balance of zero too
      if (balance === '0') return
      provider.prices.getPrice(address, decimals, BigInt(balance)).then(
        (price) => add(address, price ?? null),
        () => add(address, 'failed'),
      )
    })

    return () => {
      isCurrent = false
    }
  }, [provider, items, pollCount])

  if (!provider) return
  return found?.provider === provider ? found.prices : {}
}

export default useSwarmPrices
