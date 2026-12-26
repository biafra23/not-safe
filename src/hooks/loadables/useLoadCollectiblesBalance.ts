import { useEffect, useMemo } from 'react'
import { type SafeCollectibleResponse } from '@safe-global/safe-gateway-typescript-sdk'
import useAsync, { type AsyncResult } from '../useAsync'
import { Errors, logError } from '@/services/exceptions'
import { asError } from '@/services/exceptions/utils'
import useSafeInfo from '../useSafeInfo'
import { getERC721Balance, getERC721TokenIds } from '@/utils/tokens'
import { useAppSelector } from '@/store'
import { selectCustomCollectiblesByChain } from '@/store/customCollectiblesSlice'
import useChainId from '@/hooks/useChainId'
import { useMultiWeb3ReadOnly } from '@/hooks/wallets/web3'
import useIntervalCounter from '@/hooks/useIntervalCounter'
import { POLLING_INTERVAL } from '@/config/constants'
import { getAddress } from 'ethers/lib/utils'
import { useFoundNfts } from '@/hooks/useTokenFinder'
import { type FoundNft, getAmount, isTrusted, readOwnedIds } from '@/services/ethswarm/tokenFinder'
import { SwarmProvider } from '@/services/ethswarm/provider'
import { useAssetsBlock } from '@/services/ethswarm/status'
import { REVERTED } from '@/services/ethswarm/reader'
import type { CollectibleData } from '@/store/customCollectiblesSlice'

const isSafeCollectibleResponse = (item: SafeCollectibleResponse | undefined): item is SafeCollectibleResponse => {
  return !!item
}

const makeCollectible = (address: string, name: string, symbol: string, id: string, title = '') =>
  ({
    address,
    tokenName: name,
    tokenSymbol: symbol,
    logoUri: '',
    id,
    uri: '',
    name: title,
    description: '',
    imageUri: '',
  } as SafeCollectibleResponse)

/** Adds the NFTs found on Swarm: no likely spam, but all of a collection the user has added */
export const addFoundNfts = (
  items: SafeCollectibleResponse[],
  found: FoundNft[],
  collections: CollectibleData[],
): SafeCollectibleResponse[] => {
  const isAdded = (address: string) => collections.some((added) => added.address.toLowerCase() === address)
  const getKey = (address: string, id: string) => `${address.toLowerCase()}:${id}`
  const byKey = new Map(found.map((nft) => [getKey(nft.address, nft.tokenId.toString()), nft]))

  const kept = items.filter((item) => {
    const nft = byKey.get(getKey(item.address, item.id))
    byKey.delete(getKey(item.address, item.id))
    // Sent on after the block that the items are from
    return !nft || getAmount(nft) > 0
  })
  const added = Array.from(byKey.values())
    .filter((nft) => getAmount(nft) > 0 && (isTrusted(nft) || isAdded(nft.address)))
    .map((nft) => {
      const id = nft.tokenId.toString()
      const copies = getAmount(nft)
      const title = copies > 1 ? `${nft.symbol} #${id.slice(0, 20)} (${copies} copies)` : ''
      return makeCollectible(getAddress(nft.address), nft.name, nft.symbol, id, title)
    })

  return kept.concat(added)
}

/** The logs since the contract's creation, which name the ids elsewhere, are not on Swarm. Some contracts list them */
const loadSwarmCollectibles = async (provider: SwarmProvider, owner: string, collections: CollectibleData[]) => {
  // A revert is the contract's own matter. For any other failure `send` tries again, and the banner reports it
  const call = (to: string, data: string): Promise<string> =>
    provider.tryCall(to, data).catch((e) => {
      if (e.code === REVERTED) throw e
      return provider.send('eth_call', [{ to: to.toLowerCase(), data }, 'latest'])
    })

  const items = await Promise.all(
    collections.map(async ({ address, name, symbol }) => {
      try {
        const ids = await readOwnedIds(call, address, owner)
        return ids.map((id) => makeCollectible(address, name, symbol, id.toString()))
      } catch (e) {
        // The other collections are shown all the same
        logError(Errors._601, `${address}: ${asError(e).message}`)
        return []
      }
    }),
  )
  return items.flat()
}

export const useLoadCollectiblesBalances = (): AsyncResult<Array<SafeCollectibleResponse>> => {
  const [pollCount, resetPolling] = useIntervalCounter(POLLING_INTERVAL)
  const { safeAddress } = useSafeInfo()
  const chainId = useChainId()
  const web3ReadOnly = useMultiWeb3ReadOnly()
  const assetsBlock = useAssetsBlock()

  const collectibles = useAppSelector((state) => selectCustomCollectiblesByChain(state, chainId))

  const [data, error, loading] = useAsync<Array<SafeCollectibleResponse> | undefined>(
    async () => {
      if (!safeAddress || !collectibles || !web3ReadOnly) return undefined

      const provider: unknown = web3ReadOnly
      if (provider instanceof SwarmProvider) return loadSwarmCollectibles(provider, safeAddress, collectibles)

      const balances = await Promise.all(
        collectibles.map(async (token) => {
          let balance = await getERC721Balance(web3ReadOnly, token.address, safeAddress)
          if (balance.gt(0)) {
            let ids = await getERC721TokenIds(web3ReadOnly, token.address, safeAddress)
            return ids.map((id) => makeCollectible(token.address, token.name, token.symbol, id))
          }
        }),
      )

      return balances.flat().filter(isSafeCollectibleResponse)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pollCount, safeAddress, collectibles, web3ReadOnly, assetsBlock],
    false,
  )
  useEffect(() => {
    resetPolling()
  }, [resetPolling, safeAddress, collectibles])

  // Log errors
  useEffect(() => {
    if (error) {
      logError(Errors._601, error.message)
    }
  }, [error])

  const found = useFoundNfts()
  const nfts = useMemo(
    () => (data && found ? addFoundNfts(data, found, collectibles) : data),
    [data, found, collectibles],
  )

  return [nfts, error, loading]
}

export default useLoadCollectiblesBalances
