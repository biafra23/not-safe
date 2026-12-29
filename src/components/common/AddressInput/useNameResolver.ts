import type { JsonRpcProvider } from '@ethersproject/providers'
import { useCallback, useEffect, useState } from 'react'
import useChainId from '@/hooks/useChainId'
import { useWeb3ReadOnly } from '@/hooks/wallets/web3'
import { isDomain, type ResolvedName, resolveName } from '@/services/ens'
import { OLD_ADDRESS } from '@/services/ethswarm/provider'
import { asError } from '@/services/exceptions/utils'

/** Longer than between two letters: each lookup takes many reads, and nothing stops one */
const DEBOUNCE = 500
/** Until a name that has no answer yet is given up */
export const _TIME_LIMIT = 60_000
/** At the start, the state that is read first can be an old one */
const NEXT_TRY_DELAY = 3_000
/** Until then, a node of another network can be the one from before a switch, and one without an answer can come back */
const SWITCH_TIME = 20_000
const NO_ANSWER_REASON = 'the node does not answer'

type Outcome = {
  name: string
  shortName: string
  attempt: number
  resolved?: ResolvedName
  error?: Error
  reason?: string
}

export type NameResolution = {
  /** The name that is looked up. Empty where the value is none */
  name: string
  isResolving: boolean
  error?: Error
  /** Of the error, where there is more to say */
  reason?: string
  /** Of `name`, to take its place in the field */
  address?: string
  /** The last name that was found. It stays when its address has taken its place in the field */
  resolved?: ResolvedName & { name: string }
  retry: () => void
}

/** Undefined where the node is of the network, and otherwise what is wrong with it */
const getProblem = async (provider: JsonRpcProvider, chainId: string): Promise<string | undefined> => {
  let nodeChainId: number | undefined
  let hasChanged = false
  try {
    nodeChainId = (await provider.getNetwork()).chainId
  } catch (e) {
    // Another one than at the start: ethers has no use for the node any more then
    nodeChainId = (e as { detectedNetwork?: { chainId: number } }).detectedNetwork?.chainId
    hasChanged = true
  }
  if (nodeChainId === undefined) return NO_ANSWER_REASON
  if (nodeChainId.toString() !== chainId) return `the node is of network ${nodeChainId}, not ${chainId}`
  return hasChanged ? 'the node changed its network, please load the page again' : undefined
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Phones put a space after a word, and links can have the prefix of the network */
const toName = (value: string, shortName: string): string => {
  const name = value.trim()
  const prefix = `${shortName}:`
  const bare = shortName && name.toLowerCase().startsWith(prefix) ? name.slice(prefix.length) : name
  return isDomain(bare) ? bare : ''
}

/** Looks up the address of a name that was entered, and always ends: with the address or with what is wrong */
const useNameResolver = (value = '', shortName = ''): NameResolution => {
  const provider = useWeb3ReadOnly()
  const chainId = useChainId()
  const name = toName(value, shortName)
  const [attempt, setAttempt] = useState(0)
  const [outcome, setOutcome] = useState<Outcome>()
  const isOfNetwork = outcome?.shortName === shortName
  const isKnown = !!name && isOfNetwork && outcome.name === name && outcome.attempt === attempt
  // Once found it does not change by itself. After a failure, another connection can do better
  const isWanted = !!name && !(isKnown && outcome.resolved)

  const retry = useCallback(() => setAttempt((attempt) => attempt + 1), [])
  // Entered once more, a name is looked up again: by then it can have another address
  useEffect(() => retry, [name, retry])

  useEffect(() => {
    if (!isWanted) return
    let isCurrent = true
    const finish = (result: Pick<Outcome, 'resolved' | 'error' | 'reason'>) => {
      if (!isCurrent) return
      isCurrent = false
      setOutcome({ name, shortName, attempt, ...result })
    }
    const fail = (reason: string) => finish({ error: new Error('Name lookup failed'), reason })
    let lastReason = provider ? NO_ANSWER_REASON : 'not connected to the network'

    const startedAt = Date.now()
    let tries = 0
    const lookUp = async () => {
      while (provider && isCurrent) {
        // The one of the network before stays until the new one has answered. A name can be someone else's there
        lastReason = NO_ANSWER_REASON
        const problem = await getProblem(provider, chainId)
        if (problem) {
          lastReason = problem
          // One try alone can take that long
          if (tries++ > 0 && Date.now() - startedAt > SWITCH_TIME) return fail(lastReason)
          await delay(NEXT_TRY_DELAY)
          continue
        }
        lastReason = 'it took too long'
        try {
          const resolved = await resolveName(provider, name)
          return finish(resolved ? { resolved } : { error: new Error(`No address set for ${name}`) })
        } catch (e) {
          const error = asError(e)
          if (error.name !== OLD_ADDRESS) return fail(error.message)
          lastReason = error.message
          await delay(NEXT_TRY_DELAY)
        }
      }
    }
    const start = setTimeout(lookUp, DEBOUNCE)
    const limit = setTimeout(() => fail(lastReason), _TIME_LIMIT)

    return () => {
      isCurrent = false
      clearTimeout(start)
      clearTimeout(limit)
    }
  }, [isWanted, name, shortName, attempt, provider, chainId])

  return {
    name,
    isResolving: !!name && !isKnown,
    error: isKnown ? outcome.error : undefined,
    reason: isKnown ? outcome.reason : undefined,
    address: isKnown ? outcome.resolved?.address : undefined,
    resolved: isOfNetwork && outcome.resolved ? { ...outcome.resolved, name: outcome.name } : undefined,
    retry,
  }
}

export default useNameResolver
