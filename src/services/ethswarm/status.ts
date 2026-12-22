import ExternalStore from '@/services/ExternalStore'
import type { FreedomSource, SwarmBase } from './client'

export type SwarmFailures = Record<string, { method: string; message: string }>

/** The block a Safe's listed history starts at, which is later than Swarm's first block for a busy Safe */
type HistoryStart = { safeAddress: string; block: number }

export type SwarmStatus =
  | { state: 'connecting' }
  | { state: 'error'; message: string }
  | { state: 'ready'; base: SwarmBase; node: string; failures: SwarmFailures; historyStart?: HistoryStart }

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

export const setHistoryStart = (safeAddress: string, block: number) => {
  const status = getSwarmStatus()
  if (status?.state !== 'ready') return

  const { historyStart } = status
  if (historyStart?.safeAddress === safeAddress && historyStart.block === block) return
  setSwarmStatus({ ...status, historyStart: { safeAddress, block } })
}
