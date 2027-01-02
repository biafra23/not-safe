import { setLastError } from '@/services/feedback/lastError'
import { useEffect, useRef } from 'react'
import { type MulticallProvider } from 'ethers-multicall-provider'
import type { JsonRpcProvider } from '@ethersproject/providers'
import useChainId from '@/hooks/useChainId'
import useSafeAddress from '@/hooks/useSafeAddress'
import { updateFinder } from '@/hooks/useTokenFinder'
import { getWeb3ReadOnly, setMultiWeb3ReadOnly, setWeb3ReadOnly } from '@/hooks/wallets/web3'
import { useAppDispatch, useAppSelector } from '@/store'
import { safeInfoSlice } from '@/store/safeInfoSlice'
import { selectSwarmNode } from '@/store/settingsSlice'
import { isSwarmChain } from '@/services/ethswarm'
import { connectSwarm, type SwarmBase, type SwarmConnection } from '@/services/ethswarm/client'
import { ExpiredError, StuckError } from '@/services/ethswarm/errors'
import { updateHistory } from '@/services/ethswarm/historyStore'
import { keepNewest } from '@/services/ethswarm/keepNewest'
import { SwarmProvider } from '@/services/ethswarm/provider'
import { SwarmReader } from '@/services/ethswarm/reader'
import {
  clearReadFailures,
  getFreedomSource,
  retrySwarm,
  setFreedomOnly,
  setFreedomSource,
  setFreedomUsage,
  setReadFailure,
  setSwarmStatus,
  useFreedomOnly,
  useSwarmRetries,
} from '@/services/ethswarm/status'
import { asError } from '@/services/exceptions/utils'

/** What stops again and again would do so for ever, like a call that this device takes too long to compute */
export const _MAX_RESTARTS = 3
/** After this long without a stop they are counted anew, in ms. More than it takes to find that one has stopped */
const HEALTHY_PERIOD = 30 * 60_000
/** One found stopped this soon after the page was in the background was stopped there, in ms */
const RETURN_PERIOD = 2 * 60_000
/** The connection of a phone that wakes up may not be back yet, in ms */
export const _RESTART_PAUSE = 5_000

const resetProviders = () => {
  setWeb3ReadOnly(undefined)
  setMultiWeb3ReadOnly(undefined)
}

/** What is found of a Safe is kept while others are open, and only the open one's goes on to newer blocks */
const updateSafe = (provider: unknown, safeAddress: string) => {
  if (!(provider instanceof SwarmProvider) || !safeAddress) return
  updateHistory(provider, safeAddress)
  updateFinder(provider, safeAddress)
}

/** Reads mainnet from Swarm: the counterpart of `useInitWeb3`, which does the other networks. */
export const useInitSwarm = () => {
  const isSwarm = isSwarmChain(useChainId())
  const node = useAppSelector(selectSwarmNode)
  const retries = useSwarmRetries()
  const freedomOnly = useFreedomOnly()
  const safeAddress = useSafeAddress()
  const dispatch = useAppDispatch()
  const openSafe = useRef(safeAddress)
  openSafe.current = safeAddress

  useEffect(clearReadFailures, [safeAddress])
  useEffect(() => updateSafe(getWeb3ReadOnly(), safeAddress), [safeAddress])

  const isRestart = useRef(false)
  const restarts = useRef(0)

  // Another node in the settings, by whichever way, is the later choice: it is used, not Freedom Browser's own one
  const lastNode = useRef(node)
  useEffect(() => {
    if (lastNode.current === node) return
    lastNode.current = node
    setFreedomOnly(false)
  }, [node])

  useEffect(() => {
    if (!isSwarm) {
      isRestart.current = false
      return
    }

    // The user began this one, or chose something else
    if (!isRestart.current) restarts.current = 0
    const isAutomatic = isRestart.current
    const abort = new AbortController()
    let pause: ReturnType<typeof setTimeout> | undefined

    const restart = () => {
      restarts.current++
      isRestart.current = true
      retrySwarm()
    }

    const start = () => {
      resetProviders()
      // The Safe as it was at another block stays there until it is read again, and for good if that fails
      dispatch(safeInfoSlice.actions.set({ data: undefined, loading: true }))
      setSwarmStatus({ state: 'connecting', ...(isRestart.current && { isRestart: true }) })
      isRestart.current = false
    }

    const fail = (error: Error) => {
      if (abort.signal.aborted) return
      const expired = error instanceof ExpiredError ? error.expires : undefined
      if (isAutomatic && !shownAt && !expired && restarts.current < _MAX_RESTARTS) {
        pause = setTimeout(restart, _RESTART_PAUSE)
        return
      }
      setLastError(asError(error).message)
      setSwarmStatus({ state: 'error', message: asError(error).message, expired })
    }

    let stopUpdates = () => {}
    let shownAt: number | undefined
    let returnedAt = 0
    const onVisibility = () => {
      if (!document.hidden) returnedAt = Date.now()
    }
    document.addEventListener('visibilitychange', onVisibility)
    const show = (connection: SwarmConnection) => {
      if (abort.signal.aborted) return
      shownAt = Date.now()

      const { base, node, sources, expires } = connection
      setSwarmStatus({ state: 'ready', base, node, sources, expires, failures: {} })

      // A Safe is shown as of one block. So if something of it is missing there, all of it comes from the older one
      let isLeft = false
      const useSnapshot = ({ method, message }: { method: string; message: string }) => {
        if (isLeft || abort.signal.aborted) return
        isLeft = true
        stopUpdates()
        start()
        connection.toSnapshot(`something newer is missing on this Swarm node (${method}: ${message})`).then(show, fail)
      }

      // One provider for both stores: reads are not batched into multicalls, because each one is kept by its
      // own request, and one that fails must not take the others with it
      const onFailure: typeof setReadFailure = (...args) => {
        if (!isLeft) setReadFailure(...args)
      }
      const provider = new SwarmProvider(
        new SwarmReader(connection, onFailure, undefined, useSnapshot),
        () => openSafe.current,
      )
      setWeb3ReadOnly(provider)
      setMultiWeb3ReadOnly(provider as JsonRpcProvider as MulticallProvider<JsonRpcProvider>)

      // From the older block nothing goes on by itself, as the node lacks something of the newer ones
      if (base.snapshotReason) return
      const leave = new AbortController()
      abort.signal.addEventListener('abort', () => leave.abort())
      stopUpdates = () => leave.abort()
      const onChange = (base: SwarmBase, assetsBase: SwarmBase) =>
        setSwarmStatus((status) => (status?.state === 'ready' ? { ...status, base, assetsBase } : status))
      const onAssets = () => {
        updateSafe(provider, openSafe.current)
      }
      const onNonce = () => {
        updateHistory(provider, openSafe.current)
      }
      const onDropped = () => {
        isLeft = true
        retrySwarm()
      }
      keepNewest(
        connection,
        provider,
        { onChange, onNonce, onAssets, onDropped, isLimited: !!getFreedomSource() },
        leave.signal,
      )
    }

    start()
    // While it connects at first, that fails instead, and the user can try again: else it could go on like that for ever
    const onStuck = () => {
      if (abort.signal.aborted || !shownAt) return
      // A device that stops it in the background does so each time. The limit is for one that stops while it is looked at
      const now = Date.now()
      if (now - returnedAt < RETURN_PERIOD || now - shownAt > HEALTHY_PERIOD) restarts.current = 0
      if (restarts.current >= _MAX_RESTARTS) {
        abort.abort()
        start()
        setFreedomSource(undefined)
        setFreedomUsage(undefined)
        setLastError(new StuckError().message)
        setSwarmStatus({ state: 'error', message: new StuckError().message })
        return
      }
      restart()
    }
    const options = {
      ...{ chosen: node, freedomOnly, getSafeAddress: () => openSafe.current },
      ...{ onFreedom: setFreedomSource, onFreedomUsage: setFreedomUsage, onStuck },
    }
    connectSwarm(options, abort.signal).then(show, fail)

    return () => {
      clearTimeout(pause)
      document.removeEventListener('visibilitychange', onVisibility)
      abort.abort()
      resetProviders()
      setSwarmStatus(undefined)
      setFreedomSource(undefined)
      setFreedomUsage(undefined)
    }
  }, [isSwarm, node, retries, freedomOnly, dispatch])
}
