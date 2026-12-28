import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getAddress } from 'ethers/lib/utils'
import { useMultiWeb3ReadOnly } from '@/hooks/wallets/web3'
import type { OwnerCheck, OwnerClaims } from '@/services/ethswarm/client'
import { SwarmProvider } from '@/services/ethswarm/provider'
import { asError } from '@/services/exceptions/utils'
import { sameAddress } from '@/utils/addresses'

/** Safes whose owners are read in one go. Each takes about as many reads as opening it */
export const PAGE = 10
const AT_ONCE = 3
const MAX_PAGES = 5

export type OwnedSafes = {
  owner: string
  /** Where the index ends. Undefined where it could not be read: then only added Safes were checked */
  index?: Pick<OwnerClaims, 'block' | 'timestamp'>
  indexError?: Error
  /** All that it names so far, the known ones first */
  safes: string[]
  /** Missing for those that are still to be read */
  checks: Record<string, OwnerCheck>
  /** The first of `safes` that nobody has asked for yet */
  asked: number
  /** From where the index goes on, null at its end */
  next: number | null
}

/** What is not so in a state from before the end of the index can be so since */
export const isDoubtful = (check: OwnerCheck | undefined, index: OwnedSafes['index']): boolean =>
  !!index && (check?.result === 'notOwner' || check?.result === 'notKnown') && check.block < index.block

/** Those that the user has added come first, as only they are known to be the user's. Then in the order of the index */
export const _sortSafes = (safes: string[], known: string[]): string[] => {
  const isKnown = (safe: string) => known.some((address) => sameAddress(address, safe))
  const unique = [...new Set(safes.map((safe) => getAddress(safe)))]
  return [...unique.filter(isKnown), ...unique.filter((safe) => !isKnown(safe))]
}

/** The Safes that the user has added, with the owners they had when they were read last */
export type KnownSafes = Array<{ address: string; owners: string[] }>

/** The Safes that the index of owners names for an address, each checked at the newest state */
const useOwnedSafes = (added: KnownSafes) => {
  const known = useMemo(() => added.map(({ address }) => address), [added])
  const provider: unknown = useMultiWeb3ReadOnly()
  const source = provider instanceof SwarmProvider ? provider.owners : undefined
  const [found, setFound] = useState<OwnedSafes>()
  const [error, setError] = useState<Error>()
  const [isLoading, setIsLoading] = useState(false)
  // What an earlier search still finds is not shown
  const search = useRef(0)
  // The connection was replaced while there was something of it here
  const [isInterrupted, setIsInterrupted] = useState(false)
  const isUsed = useRef(false)

  const clear = useCallback(() => {
    search.current++
    isUsed.current = false
    setFound(undefined)
    setError(undefined)
    setIsLoading(false)
  }, [])
  const reset = useCallback(() => {
    clear()
    setIsInterrupted(false)
  }, [clear])
  // Another node, or another state of it
  useEffect(
    () => () => {
      const wasUsed = isUsed.current
      clear()
      if (wasUsed) setIsInterrupted(true)
    },
    [source, clear],
  )

  const run = useCallback(async (task: (isCurrent: () => boolean) => Promise<void>) => {
    const id = search.current
    const isCurrent = () => id === search.current
    setIsLoading(true)
    setError(undefined)
    try {
      await task(isCurrent)
    } catch (e) {
      if (isCurrent()) setError(asError(e))
    } finally {
      if (isCurrent()) setIsLoading(false)
    }
  }, [])

  const check = useCallback(
    async (owner: string, safes: string[], isCurrent: () => boolean) => {
      if (!source) return
      const waiting = [...safes]
      const work = async () => {
        for (let safe = waiting.shift(); safe && isCurrent(); safe = waiting.shift()) {
          const address = safe
          const result = await source
            .check(owner, address)
            .catch((e): OwnerCheck => ({ block: 0, result: 'unknown', reason: asError(e).message }))
          if (!isCurrent()) return
          setFound((found) => found && { ...found, checks: { ...found.checks, [address]: result } })
        }
      }
      await Promise.all(Array.from({ length: AT_ONCE }, work))
    },
    [source],
  )

  const find = useCallback(
    async (owner: string) => {
      reset()
      await run(async (isCurrent) => {
        if (!source) throw new Error('Not connected to Swarm yet, please try again in a moment.')
        isUsed.current = true
        // All that are added are checked, whether the index names them or not, as it can be late, and so can the owners
        // that were read last. They only say which come first
        const isOwn = ({ owners }: KnownSafes[number]) => owners.some((address) => sameAddress(address, owner))
        const own = added.filter(isOwn).map(({ address }) => address)
        let indexError: Error | undefined
        const claims = await source.find(owner).catch((error) => {
          if (!known.length) throw error
          indexError = asError(error)
          return undefined
        })
        if (!isCurrent()) return
        const safes = _sortSafes([...own, ...known, ...(claims?.safes ?? [])], known)
        const index = claims && { block: claims.block, timestamp: claims.timestamp }
        setFound({ owner, index, indexError, safes, checks: {}, asked: PAGE, next: claims?.next ?? null })
        await check(owner, safes.slice(0, PAGE), isCurrent)
      })
    },
    [source, added, known, reset, run, check],
  )

  const more = useCallback(async () => {
    if (!found || !source) return
    await run(async (isCurrent) => {
      let { index, safes, asked, next } = found
      const start = Math.min(asked, safes.length)
      // Pages can hold nothing new, but not without end, as the user can press again
      for (let pages = 0; start >= safes.length && next !== null && pages < MAX_PAGES; pages++) {
        let page = await source.find(found.owner, next)
        // `next` counts in an index that ends at the same block. A newer one is read from its start
        if (page.block !== index?.block) page = await source.find(found.owner)
        if (!isCurrent()) return
        index = { block: page.block, timestamp: page.timestamp }
        // Only the new ones are sorted, as those before are on the page already
        const added = page.safes.filter((safe) => !safes.includes(safe))
        safes = [...safes, ..._sortSafes(added, known)]
        next = page.next
        // Kept also where the page after it fails
        const read = { index, safes, asked: start, next }
        setFound((found) => found && { ...found, ...read })
      }
      asked = start + PAGE
      setFound((found) => found && { ...found, index, safes, asked, next })
      await check(found.owner, safes.slice(start, asked), isCurrent)
    })
  }, [found, source, known, run, check])

  /** Reads those again that could not be read, or only in a state that was too old */
  const retry = useCallback(async () => {
    if (!found) return
    const failed = found.safes.filter((safe) => {
      const check = found.checks[safe]
      return check?.result === 'unknown' || isDoubtful(check, found.index)
    })
    setFound({
      ...found,
      checks: Object.fromEntries(Object.entries(found.checks).filter(([safe]) => !failed.includes(safe))),
    })
    await run((isCurrent) => check(found.owner, failed, isCurrent))
  }, [found, run, check])

  return useMemo(
    () => ({ isReady: !!source, isInterrupted, found, error, isLoading, find, more, retry, reset }),
    [source, isInterrupted, found, error, isLoading, find, more, retry, reset],
  )
}

export default useOwnedSafes
