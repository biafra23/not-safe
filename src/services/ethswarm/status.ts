import { isEqual } from 'lodash'
import ExternalStore from '@/services/ExternalStore'
import type { SwarmSources } from './catalog'
import type { FreedomSource, FreedomUsage, SwarmBase } from './client'

export type SwarmFailures = Record<string, { method: string; message: string }>

/** What a Safe's listed history covers so far */
export type HistoryRange = {
  safeAddress: string
  block: number
  /** Of that block, in seconds, where it is known */
  timestamp?: number
  /** Where it ends. The index can go further by now, if that could not be read yet */
  upTo?: { block: number; timestamp: number }
}

export type SwarmStatus =
  /** `isRestart`: what read from Swarm before stopped answering */
  | { state: 'connecting'; isRestart?: boolean }
  /** `expired`: since when this copy of the app is too old, in seconds, where that is the reason */
  | { state: 'error'; message: string; expired?: number }
  | {
      state: 'ready'
      base: SwarmBase
      /** The block that the token balances were read at last, where that is an earlier one than that of the Safe itself */
      assetsBase?: SwarmBase
      node: string
      sources: SwarmSources
      failures: SwarmFailures
      history?: HistoryRange
      /** When this copy of the app becomes too old, in seconds */
      expires?: number
    }

export const {
  getStore: getSwarmStatus,
  setStore: setSwarmStatus,
  useStore: useSwarmStatus,
} = new ExternalStore<SwarmStatus>()

/** Changes when the state, or the tokens, were read again at a newer block: then whoever polls them need not wait */
export const useStateBlock = (): string | undefined => {
  const status = useSwarmStatus()
  return status?.state === 'ready' ? status.base.blockHash : undefined
}
export const useAssetsBlock = (): string | undefined => {
  const status = useSwarmStatus()
  return status?.state === 'ready' ? `${status.base.blockHash}:${status.assetsBase?.blockHash}` : undefined
}

/** Set while Freedom Browser's own node is read from */
export const {
  getStore: getFreedomSource,
  setStore: setFreedomSource,
  useStore: useFreedomSource,
} = new ExternalStore<FreedomSource>()

/** Apart from the source, as it changes each second */
export const { setStore: setFreedomUsage, useStore: useFreedomUsage } = new ExternalStore<FreedomUsage>()

/** The user's choice to read from Freedom Browser's own node only: until another one is chosen, or the page is loaded again */
export const { setStore: setFreedomOnly, useStore: useFreedomOnly } = new ExternalStore<boolean>(false)

/** Bumped to connect again after a failure */
const retries = new ExternalStore<number>(0)
export const useSwarmRetries = retries.useStore
export const retrySwarm = () => retries.setStore((count) => (count ?? 0) + 1)

/** Goes to the newest block at once, where the state follows it. False where that failed */
export const { getStore: getUpdateNow, setStore: setUpdateNow } = new ExternalStore<() => Promise<boolean>>()

/** Of a message in the list of failed reads: it can quote what was asked for, which can be long */
const MAX_MESSAGE = 200

/** Keeps the reads that have failed and not succeeded since: a view may show nothing where one is missing. */
export const setReadFailure = (key: string, failure: SwarmFailures[string] | undefined) => {
  const status = getSwarmStatus()
  if (status?.state !== 'ready' || (!failure && !status.failures[key])) return

  const failures = { ...status.failures }
  if (failure) {
    const { method, message } = failure
    failures[key] = { method, message: message.length > MAX_MESSAGE ? `${message.slice(0, MAX_MESSAGE)}…` : message }
    if (isEqual(failures, status.failures)) return
  } else {
    delete failures[key]
  }
  setSwarmStatus({ ...status, failures })
}

/** When another Safe opens: its reads have not failed */
export const clearReadFailures = () => {
  const status = getSwarmStatus()
  if (status?.state === 'ready' && Object.keys(status.failures).length) setSwarmStatus({ ...status, failures: {} })
}

export const setHistoryRange = (history: HistoryRange) => {
  const status = getSwarmStatus()
  if (status?.state !== 'ready' || isEqual(status.history, history)) return

  setSwarmStatus({ ...status, history })
}
