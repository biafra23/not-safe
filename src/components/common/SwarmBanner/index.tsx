import type { ReactElement } from 'react'
import { Alert, Button, Link as MuiLink } from '@mui/material'
import Link from 'next/link'
import { useRouter } from 'next/router'
import useChainId from '@/hooks/useChainId'
import useSafeAddress from '@/hooks/useSafeAddress'
import { AppRoutes } from '@/config/routes'
import { isSwarmChain } from '@/services/ethswarm'
import { retrySwarm, useSwarmStatus } from '@/services/ethswarm/status'

const formatBlock = (block: number) => block.toLocaleString('en-US')

const formatTime = (seconds: number) =>
  new Date(seconds * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

/** Says how old the shown state of mainnet is, where its history starts, and which reads failed. */
const SwarmBanner = (): ReactElement | null => {
  const isSwarm = isSwarmChain(useChainId())
  const status = useSwarmStatus()
  const router = useRouter()
  const safeAddress = useSafeAddress()

  if (!isSwarm || !status) return null

  if (status.state === 'connecting') {
    return (
      <Alert severity="info" data-testid="swarm-banner">
        Connecting to Swarm and verifying the Ethereum mainnet state…
      </Alert>
    )
  }

  if (status.state === 'error') {
    return (
      <Alert
        severity="error"
        data-testid="swarm-banner"
        action={
          <Button size="small" color="inherit" onClick={retrySwarm}>
            Retry
          </Button>
        }
      >
        Ethereum mainnet could not be read from Swarm. Retry, or choose a Swarm node that holds the whole state in the{' '}
        <Link href={{ pathname: AppRoutes.settings.environmentVariables, query: router.query }} passHref legacyBehavior>
          <MuiLink>settings</MuiLink>
        </Link>
        . {status.message}
      </Alert>
    )
  }

  const { base, node, historyStart } = status
  const firstBlock = historyStart?.safeAddress === safeAddress ? historyStart.block : base.firstBlock
  const failures = Object.values(status.failures)

  return (
    <div data-testid="swarm-banner">
      <Alert severity="info" title={`Swarm node: ${node}`}>
        Read-only: this is Ethereum mainnet at block {formatBlock(base.block)} ({formatTime(base.timestamp)}), read from
        Swarm. Anything newer is not shown, and the transaction history starts at block {formatBlock(firstBlock)}.
      </Alert>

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
