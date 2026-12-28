import { type ReactElement, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Button, CircularProgress, Skeleton, Typography } from '@mui/material'
import { SafeTxContext } from '@/components/tx-flow/SafeTxProvider'
import useAsync from '@/hooks/useAsync'
import useSafeInfo from '@/hooks/useSafeInfo'
import { useWeb3ReadOnly } from '@/hooks/wallets/web3'
import { formatBlock, formatBlockTime } from '@/services/ethswarm/format'
import { SwarmProvider } from '@/services/ethswarm/provider'
import { getStaleReason, simulate, type Simulation } from '@/services/ethswarm/signing'
import { retrySwarm, useSwarmStatus } from '@/services/ethswarm/status'
import { findRecentState, LOOK_LIMIT } from '@/services/tx/tx-sender/swarmCheck'
import { isSwarmChain } from '@/services/ethswarm'
import useChainId from '@/hooks/useChainId'

const SIMULATION: Record<Simulation['result'], { severity: 'success' | 'error' | 'warning'; text: string }> = {
  passes: { severity: 'success', text: 'Tried out on this state: it works' },
  fails: { severity: 'error', text: 'Tried out on this state: it fails' },
  unchecked: { severity: 'warning', text: 'NOT CHECKED whether this transaction works' },
}

/** How often it is looked whether the state is still recent enough, in ms: nothing else says so while no newer one comes */
const CLOCK_DELAY = 10_000
/** For the page to begin to connect again, in ms */
const RETRY_DELAY = 500

/** What a transaction would do on the state from Swarm, and of when that is. Only where it is read from there */
const SwarmTxCheck = (): ReactElement | null => {
  const { safeTx } = useContext(SafeTxContext)
  const { safe } = useSafeInfo()
  const status = useSwarmStatus()
  const web3: unknown = useWeb3ReadOnly()
  const provider = web3 instanceof SwarmProvider ? web3 : undefined
  const base = status?.state === 'ready' ? status.base : undefined

  const isSwarm = isSwarmChain(useChainId())
  const [isLooking, setIsLooking] = useState(false)
  const [problem, setProblem] = useState<string>()
  const isMounted = useRef(false)
  const isRunning = useRef(false)
  const look = useCallback(async (shouldConnect = false) => {
    if (isRunning.current) return
    isRunning.current = true
    setIsLooking(true)
    setProblem(undefined)
    if (shouldConnect) {
      retrySwarm()
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY))
    }
    const problem = await findRecentState().then(
      () => undefined,
      (error: Error) => error.message,
    )
    isRunning.current = false
    if (!isMounted.current) return
    setProblem(problem)
    setIsLooking(false)
  }, [])

  useEffect(() => {
    isMounted.current = true
    return () => {
      isMounted.current = false
    }
  }, [])

  const [, setClock] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => setClock((count) => count + 1), CLOCK_DELAY)
    return () => clearInterval(timer)
  }, [])

  const stale = provider && base ? getStaleReason(base) : 'this page is not connected to Swarm'
  // The newest there is, for whoever is about to sign: at first, and once what is known gets too old
  const isStale = !!stale
  const wasStale = useRef<boolean>()
  useEffect(() => {
    if (isSwarm && (isStale || wasStale.current === undefined)) void look()
    wasStale.current = isStale
  }, [isSwarm, isStale, look])

  // The object is another one each time something else of it changes, such as the nonce
  const { to, value, data, operation, safeTxGas, gasPrice } = safeTx?.data ?? {}
  const call = useMemo(
    () =>
      to && data && value !== undefined && operation !== undefined
        ? { to, value, data, operation, safeTxGas, gasPrice }
        : undefined,
    [to, value, data, operation, safeTxGas, gasPrice],
  )
  const [simulation, error] = useAsync(
    // While the page connects again, no Safe is loaded
    () => (provider && call && safe.address.value ? simulate(provider, safe, call) : undefined),
    // Again at each newer block
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [provider, safe, call, base?.blockHash],
  )

  if (!isSwarm) return null
  const { result, reason } = simulation ?? { result: 'unchecked' as const, reason: error?.message }
  const { severity, text } = SIMULATION[result]

  return (
    <>
      {base && (
        <Typography variant="body2" color="text.secondary">
          State from Swarm as of block {formatBlock(base.block)} {formatBlockTime(base.timestamp)}. The Safe is read
          again when you submit.
        </Typography>
      )}

      {stale && isLooking && (
        <Alert severity="info" icon={<CircularProgress size={20} />} data-testid="swarm-looking">
          Looking for the newest state of the Safe on Swarm, for up to {LOOK_LIMIT / 1000} seconds. Until then: {stale}.
        </Alert>
      )}
      {stale && !isLooking && (
        <Alert
          severity="error"
          data-testid="swarm-stale"
          action={
            <Button
              size="small"
              color="inherit"
              onClick={() => look(status?.state === 'error' || !!base?.snapshotReason)}
            >
              Try again
            </Button>
          }
        >
          Cannot be signed now: {problem ?? stale}.
        </Alert>
      )}

      {!provider || !base ? null : simulation || error ? (
        <Alert severity={severity} data-testid="swarm-simulation">
          {text}
          {reason ? `: ${reason}` : ''}.
        </Alert>
      ) : (
        <Skeleton variant="rounded" height={48} data-testid="swarm-simulation-loading" />
      )}
    </>
  )
}

export default SwarmTxCheck
