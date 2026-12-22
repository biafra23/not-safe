import { useEffect } from 'react'
import { type MulticallProvider } from 'ethers-multicall-provider'
import type { JsonRpcProvider } from '@ethersproject/providers'
import useChainId from '@/hooks/useChainId'
import { setMultiWeb3ReadOnly, setWeb3ReadOnly } from '@/hooks/wallets/web3'
import { useAppSelector } from '@/store'
import { selectSwarmNode } from '@/store/settingsSlice'
import { isSwarmChain } from '@/services/ethswarm'
import { connectSwarm } from '@/services/ethswarm/client'
import { SwarmProvider } from '@/services/ethswarm/provider'
import { SwarmReader } from '@/services/ethswarm/reader'
import {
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

  useEffect(() => {
    if (!isSwarm) return

    const abort = new AbortController()
    resetProviders()
    setSwarmStatus({ state: 'connecting' })

    connectSwarm({ chosen: node, freedomOnly, onFreedom: setFreedomSource }, abort.signal)
      .then((connection) => {
        if (abort.signal.aborted) return

        setSwarmStatus({ state: 'ready', base: connection.base, node: connection.node, failures: {} })

        // One provider for both stores: reads are not batched into multicalls, because each one is kept by its
        // own request, and one that fails must not take the others with it
        const provider = new SwarmProvider(new SwarmReader(connection, setReadFailure))
        setWeb3ReadOnly(provider)
        setMultiWeb3ReadOnly(provider as JsonRpcProvider as MulticallProvider<JsonRpcProvider>)
      })
      .catch((error) => {
        if (abort.signal.aborted) return
        setSwarmStatus({ state: 'error', message: asError(error).message })
      })

    return () => {
      abort.abort()
      resetProviders()
      setSwarmStatus(undefined)
      setFreedomSource(undefined)
    }
  }, [isSwarm, node, retries, freedomOnly])
}
