import { isEqual } from 'lodash'
import ExternalStore from '@/services/ExternalStore'
import type { FreedomSource, SwarmBase } from './client'

export type SwarmFailures = Record<string, { method: string; message: string }>

/** What a Safe's listed history covers. It starts later than Swarm's first block for a busy Safe */
export type HistoryRange = {
  safeAddress: string
  block: number
  /** Of that block, in seconds */
  timestamp: number
  /** Executions before the range, or undefined when their number could not be found */
  olderCount?: number
  /** Executions after the state block: they are listed, but the state shown is from before them */
  newerCount: number
  /** ETH sent to the Safe, newest first */
  received: Array<{ id: string; txHash: string; from: string; value: string; timestamp: number }>
}

export type SwarmStatus =
  | { state: 'connecting' }
  | { state: 'error'; message: string }
  | { state: 'ready'; base: SwarmBase; node: string; failures: SwarmFailures; history?: HistoryRange }

export const {
  getStore: getSwarmStatus,
  setStore: setSwarmStatus,
  useStore: useSwarmStatus,
} = new ExternalStore<SwarmStatus>()

/** Set while Freedom Browser's own node is read from */
export const { setStore: setFreedomSource, useStore: useFreedomSource } = new ExternalStore<FreedomSource>()

/** The user's choice to read from Freedom Browser's own node only, until the page is loaded again */
export const { setStore: setFreedomOnly, useStore: useFreedomOnly } = new ExternalStore<boolean>(false)

/** Bumped to connect again after a failure */
const retries = new ExternalStore<number>(0)
export const useSwarmRetries = retries.useStore
export const retrySwarm = () => retries.setStore((count) => (count ?? 0) + 1)

/** Keeps the reads that have failed and not succeeded since: a view may show nothing where one is missing. */
export const setReadFailure = (key: string, failure: SwarmFailures[string] | undefined) => {
  const status = getSwarmStatus()
  if (status?.state !== 'ready' || (!failure && !status.failures[key])) return

  const failures = { ...status.failures }
  if (failure) {
    failures[key] = failure
  } else {
    delete failures[key]
  }
  setSwarmStatus({ ...status, failures })
}

export const setHistoryRange = (history: HistoryRange) => {
  const status = getSwarmStatus()
  if (status?.state !== 'ready' || isEqual(status.history, history)) return

  setSwarmStatus({ ...status, history })
}
