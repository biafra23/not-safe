import type { SafeTransaction } from '@safe-global/safe-core-sdk-types'
import type { SafeInfo } from '@safe-global/safe-gateway-typescript-sdk'
import { getSafeInfo } from '@/hooks/loadables/useLoadSafeInfo'
import { getSafeImplementation } from '@/hooks/coreSDK/useInitSafeCoreSDK'
import { getWeb3ReadOnly } from '@/hooks/wallets/web3'
import { assertNotReadOnly, isSwarmChain } from '@/services/ethswarm'
import { DroppedError } from '@/services/ethswarm/errors'
import { SwarmProvider } from '@/services/ethswarm/provider'
import { getChanges, getNonceProblem, getStaleReason, simulate } from '@/services/ethswarm/signing'
import { getSwarmStatus, getUpdateNow } from '@/services/ethswarm/status'
import { bytes32ToAddress } from '@/utils/addresses'
import { getAndValidateSafeSDK } from './sdk'

/** How long a newer block is looked for before a transaction is refused, in ms. A page that has to connect anew takes a part */
export const LOOK_LIMIT = 90_000
/** Between two looks */
export const LOOK_DELAY = 5_000

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** Fails at `end`: whoever is about to sign must not wait for something that never comes */
const inTime = async <T>(promise: Promise<T>, end: number): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Swarm did not answer in time')), Math.max(0, end - Date.now()))
  })
  return Promise.race([promise, late]).finally(() => clearTimeout(timer))
}

const getProvider = (): SwarmProvider | undefined => {
  const provider: unknown = getWeb3ReadOnly()
  return provider instanceof SwarmProvider ? provider : undefined
}

/**
 * Looks for the newest block now, and again until `end` while what is known is too old. Where nothing newer can be
 * read, what is known can still be recent enough. Unless it is of a block that the chain has dropped
 */
export const findRecentState = async (end = Date.now() + LOOK_LIMIT): Promise<SwarmProvider> => {
  for (;;) {
    let failure: Error | undefined
    const update = getUpdateNow()
    if (update) {
      await inTime(update(), end).catch((error) => {
        if (error instanceof DroppedError) throw error
        failure = error
      })
    }
    // It can be another one by now, or none while the page connects again
    const provider = getProvider()
    const reason = provider ? getStaleReason(provider.base) : 'this page is not connected to Swarm'
    if (provider && !reason) return provider
    // Neither goes on by itself: the user has to connect again
    const status = getSwarmStatus()
    if (status?.state === 'error') throw new Error(status.message)
    if (provider?.base.snapshotReason) throw new Error(reason)
    if (Date.now() + LOOK_DELAY >= end) throw new Error(failure ? `${reason} (${failure.message})` : reason)
    await wait(LOOK_DELAY)
  }
}

/**
 * Before anything is signed or sent where the network is read from Swarm: reads the Safe again at the newest block, and
 * throws where it is not as it was shown, where the nonce does not fit, or where there is no recent state
 */
export const assertCurrentSafe = async (shown: SafeInfo, safeTx: SafeTransaction, isExecution: boolean) => {
  const { chainId, address } = shown
  if (!isSwarmChain(chainId)) return
  assertNotReadOnly(chainId)

  const end = Date.now() + LOOK_LIMIT
  const refuse = (reason: string) => new Error(`Nothing was signed: ${reason}.`)
  const readSafe = async (provider: SwarmProvider) => {
    const implementation = bytes32ToAddress(await getSafeImplementation(provider, address.value, chainId))
    return getSafeInfo(getAndValidateSafeSDK(), implementation)
  }

  for (;;) {
    const provider = await findRecentState(end).catch((error) => {
      throw refuse(error.message)
    })
    const { base } = provider
    let now: SafeInfo
    let unread: string | undefined
    try {
      now = await inTime(readSafe(provider), end)
      // Whether it works is shown to the user, who may know better. That nobody could try it is no basis to sign
      const { isUnread, reason } = await inTime(simulate(provider, now, safeTx.data), end)
      if (isUnread) unread = `it could not be tried out (${reason})`
    } catch (error) {
      if (Date.now() + LOOK_DELAY >= end) throw refuse((error as Error).message)
      // Of a connection that was given up meanwhile this says nothing
      if (getProvider() === provider) throw error
      await wait(LOOK_DELAY)
      continue
    }
    // Else some of it can be of the block before
    if (getProvider() !== provider || provider.base.blockHash !== base.blockHash) continue

    const changes = now.address.value === address.value ? getChanges(shown, now) : ['address']
    if (changes.length) {
      throw refuse(`the Safe has changed since it was shown (${changes.join(', ')}). Check it again`)
    }
    const problem = getNonceProblem(safeTx.data.nonce, now, isExecution)
    if (problem) throw refuse(problem)
    if (unread) throw refuse(unread)
    return
  }
}
