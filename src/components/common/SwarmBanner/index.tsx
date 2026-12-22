import type { ReactElement } from 'react'
import { Alert, Button, Link as MuiLink } from '@mui/material'
import Link from 'next/link'
import { useRouter } from 'next/router'
import useChainId from '@/hooks/useChainId'
import useSafeAddress from '@/hooks/useSafeAddress'
import { AppRoutes } from '@/config/routes'
import { isSwarmChain } from '@/services/ethswarm'
import { isFreedomBrowser } from '@/services/ethswarm/client'
import {
  retrySwarm,
  setFreedomOnly,
  useFreedomOnly,
  useFreedomSource,
  useSwarmStatus,
} from '@/services/ethswarm/status'
import { logError, Errors } from '@/services/exceptions'

const formatBlock = (block: number) => block.toLocaleString('en-US')

const formatTime = (seconds: number) =>
  new Date(seconds * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

/** In Freedom Browser: which node is read from, and the limit it sets */
const FreedomNotice = (): ReactElement | null => {
  const source = useFreedomSource()
  const freedomOnly = useFreedomOnly()

  if (!isFreedomBrowser()) return null

  const onConnect = () => source?.connect().catch((e) => logError(Errors._302, e))

  return (
    <Alert
      severity={source?.isWaiting ? 'warning' : 'info'}
      data-testid="freedom-notice"
      action={
        <>
          {source && !source.connected && (
            <Button size="small" color="inherit" onClick={onConnect}>
              Connect
            </Button>
          )}
          {(!source || freedomOnly) && (
            <Button size="small" color="inherit" onClick={() => setFreedomOnly(!freedomOnly)}>
              {freedomOnly ? 'Choose automatically' : 'Use my own node'}
            </Button>
          )}
        </>
      }
    >
      {source
        ? 'Reading through the Swarm node of Freedom Browser, which limits how much a site may read per minute. '
        : 'Freedom Browser has a Swarm node of its own, which is not used now. '}
      {source && !source.connected && 'The limit is higher once you connect this site. '}
      {source?.isWaiting && 'This minute’s share is used: the page goes on by itself within a minute.'}
    </Alert>
  )
}

/** Says how old the shown state of mainnet is, where its history starts, and which reads failed. */
const SwarmBanner = (): ReactElement | null => {
  const isSwarm = isSwarmChain(useChainId())
  const status = useSwarmStatus()
  const router = useRouter()
  const safeAddress = useSafeAddress()

  if (!isSwarm || !status) return null

  if (status.state === 'connecting') {
    return (
      <div data-testid="swarm-banner">
        <Alert severity="info">Connecting to Swarm and verifying the Ethereum mainnet state…</Alert>
        <FreedomNotice />
      </div>
    )
  }

  if (status.state === 'error') {
    return (
      <div data-testid="swarm-banner">
        <Alert
          severity="error"
          action={
            <Button size="small" color="inherit" onClick={retrySwarm}>
              Retry
            </Button>
          }
        >
          Ethereum mainnet could not be read from Swarm. Retry, or choose a Swarm node that holds the whole state in the{' '}
          <Link
            href={{ pathname: AppRoutes.settings.environmentVariables, query: router.query }}
            passHref
            legacyBehavior
          >
            <MuiLink>settings</MuiLink>
          </Link>
          . {status.message}
        </Alert>
        <FreedomNotice />
      </div>
    )
  }

  const { base, node, history } = status
  const range = history?.safeAddress === safeAddress ? history : undefined
  const firstBlock = range?.block ?? base.firstBlock
  const failures = Object.values(status.failures)

  return (
    <div data-testid="swarm-banner">
      <Alert severity="info">
        Read-only: this is Ethereum mainnet at block {formatBlock(base.block)} ({formatTime(base.timestamp)}), read from
        Swarm through {node}. Anything newer is not shown, and the transaction history starts at block{' '}
        {formatBlock(firstBlock)}
        {range && ` (${formatTime(range.timestamp)})`}.
      </Alert>
      <FreedomNotice />

      {failures.length > 0 && (
        <Alert severity="warning">
          <details>
            <summary>
              {failures.length === 1 ? '1 read' : `${failures.length} reads`} from Swarm failed, so balances, tokens or
              other values may be missing.
            </summary>
            <ul>
              {[...new Set(failures.map(({ method, message }) => `${method}: ${message}`))].map((text) => (
                <li key={text}>{text}</li>
              ))}
            </ul>
          </details>
        </Alert>
      )}
    </div>
  )
}

export default SwarmBanner
