import ExternalStore from '@/services/ExternalStore'
import type { SwarmBase } from './client'

export type SwarmFailures = Record<string, { method: string; message: string }>

export type SwarmStatus =
  | { state: 'connecting' }
  | { state: 'error'; message: string }
  | { state: 'ready'; base: SwarmBase; node: string; failures: SwarmFailures }

export const {
  getStore: getSwarmStatus,
  setStore: setSwarmStatus,
  useStore: useSwarmStatus,
} = new ExternalStore<SwarmStatus>()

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
