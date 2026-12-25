import { useEffect } from 'react'
import { type MulticallProvider } from 'ethers-multicall-provider'
import type { JsonRpcProvider } from '@ethersproject/providers'
import useChainId from '@/hooks/useChainId'
import useSafeAddress from '@/hooks/useSafeAddress'
import { setMultiWeb3ReadOnly, setWeb3ReadOnly } from '@/hooks/wallets/web3'
import { useAppSelector } from '@/store'
import { selectSwarmNode } from '@/store/settingsSlice'
import { isSwarmChain } from '@/services/ethswarm'
import { connectSwarm } from '@/services/ethswarm/client'
import { ExpiredError } from '@/services/ethswarm/errors'
import { SwarmProvider } from '@/services/ethswarm/provider'
import { SwarmReader } from '@/services/ethswarm/reader'
import {
  clearReadFailures,
  setFreedomSource,
  setReadFailure,
  setSwarmStatus,
  useFreedomOnly,
  useSwarmRetries,
} from '@/services/ethswarm/status'
import { asError } from '@/services/exceptions/utils'

const resetProviders = () => {
  setWeb3ReadOnly(undefined)
  setMultiWeb3ReadOnly(undefined)
}

/** Reads mainnet from Swarm: the counterpart of `useInitWeb3`, which does the other networks. */
export const useInitSwarm = () => {
  const isSwarm = isSwarmChain(useChainId())
  const node = useAppSelector(selectSwarmNode)
  const retries = useSwarmRetries()
  const freedomOnly = useFreedomOnly()
  const safeAddress = useSafeAddress()

  useEffect(clearReadFailures, [safeAddress])

  useEffect(() => {
    if (!isSwarm) return

    const abort = new AbortController()
    resetProviders()
    setSwarmStatus({ state: 'connecting' })

    connectSwarm({ chosen: node, freedomOnly, onFreedom: setFreedomSource }, abort.signal)
      .then((connection) => {
        if (abort.signal.aborted) return

        const { base, node, sources, expires } = connection
        setSwarmStatus({ state: 'ready', base, node, sources, expires, failures: {} })

        // One provider for both stores: reads are not batched into multicalls, because each one is kept by its
        // own request, and one that fails must not take the others with it
        const provider = new SwarmProvider(new SwarmReader(connection, setReadFailure))
        setWeb3ReadOnly(provider)
        setMultiWeb3ReadOnly(provider as JsonRpcProvider as MulticallProvider<JsonRpcProvider>)
      })
      .catch((error) => {
        if (abort.signal.aborted) return
        const expired = error instanceof ExpiredError ? error.expires : undefined
        setSwarmStatus({ state: 'error', message: asError(error).message, expired })
      })

    return () => {
      abort.abort()
      resetProviders()
      setSwarmStatus(undefined)
      setFreedomSource(undefined)
    }
  }, [isSwarm, node, retries, freedomOnly])
}
