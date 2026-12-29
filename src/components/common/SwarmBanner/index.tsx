import type { ReactElement, ReactNode } from 'react'
import { Alert, Button, Link as MuiLink, type Theme, useMediaQuery } from '@mui/material'
import Link from 'next/link'
import { useRouter } from 'next/router'
import SwarmBlock from '@/components/common/SwarmBlock'
import useChainId from '@/hooks/useChainId'
import useIntervalCounter from '@/hooks/useIntervalCounter'
import useNewestAccount from '@/hooks/useNewestAccount'
import useSafeAddress from '@/hooks/useSafeAddress'
import useSwarmGateway from '@/hooks/useSwarmGateway'
import { AppRoutes } from '@/config/routes'
import { isReadOnlyChain, isSwarmChain, SWARM_GATEWAY } from '@/services/ethswarm'
import type { SwarmSources } from '@/services/ethswarm/catalog'
import { formatDay, formatDuration, formatTime } from '@/services/ethswarm/format'
import { isFreedomBrowser, type NewestAccount, type SwarmBase } from '@/services/ethswarm/client'
import {
  getSwarmStatus,
  retrySwarm,
  setFreedomOnly,
  useFreedomOnly,
  useFreedomSource,
  useSwarmStatus,
} from '@/services/ethswarm/status'
import { logError, Errors } from '@/services/exceptions'

/** In Freedom Browser: which node is read from, where the user can choose */
const FreedomNotice = (): ReactElement | null => {
  const source = useFreedomSource()
  const freedomOnly = useFreedomOnly()

  // Then there is nothing to choose, and the line at the bottom has the limit
  if (!isFreedomBrowser() || (source?.connected && !freedomOnly)) return null

  const onConnect = async () => {
    try {
      if (!(await source?.connect())) return
      // Without the connection the state was not even looked for at a newer block. As it is now, not at the click
      const status = getSwarmStatus()
      if (status?.state !== 'ready' || status.base.snapshotReason) retrySwarm()
    } catch (e) {
      logError(Errors._302, e as Error)
    }
  }

  return (
    <Alert
      severity="info"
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
    </Alert>
  )
}

/** How long before it becomes too old the app says so in a warning of its own, in seconds */
const EXPIRY_WARNING = 7 * 24 * 60 * 60

/** The light client starts from a block that is built into the app, and refuses it when it is too old */
const ExpiryNotice = ({ expires }: { expires: number }): ReactElement | null => {
  const left = expires - Date.now() / 1000
  if (left > EXPIRY_WARNING) return null

  return (
    <Alert severity="warning" data-testid="expiry-notice">
      {left > 0
        ? `This copy of the app can check Ethereum mainnet only until ${formatTime(expires)}. Open a newer copy before.`
        : `This copy of the app has been too old to check Ethereum mainnet since ${formatTime(
            expires,
          )}. It still works ` + 'in this browser because you used it not long ago. Open a newer copy.'}
    </Alert>
  )
}

/** The newest state on Swarm is a minute old or less, as a rule. In seconds */
const OLD_STATE = 15 * 60

/** The publisher may have stopped or be behind, or this node have got nothing new */
const OldStateNotice = ({ base }: { base: SwarmBase }): ReactElement | null => {
  const age = Date.now() / 1000 - base.timestamp
  if (age < OLD_STATE) return null

  return (
    <Alert
      severity="warning"
      data-testid="old-state-notice"
      action={
        <Button size="small" color="inherit" onClick={retrySwarm}>
          Look for newer
        </Button>
      }
    >
      The newest state that could be verified through this Swarm node is {formatDuration(age)} old: that of block{' '}
      <SwarmBlock block={base.block} time={base.timestamp} />. What happened on Ethereum since then is not shown.
    </Alert>
  )
}

/** Where the app found out who publishes the data: an index can leave something out, which shows nowhere */
const SourcesText = ({ sources, node }: { sources: SwarmSources; node: string }): ReactElement => {
  const gateway = useSwarmGateway()

  return sources.from === 'catalog' ? (
    <span data-testid="swarm-sources">
      Where the data is on Swarm comes from the eth2swarm catalog: update {sources.index} of{' '}
      {formatTime(sources.updated)}, whose signature was checked.
      {sources.stale !== null &&
        ` It could not be read again now: the app uses the copy it read on ${formatTime(sources.stale)}.`}
      {sources.newer.length > 0 &&
        ` It names newer data (${sources.newer.join(', ')}) that this copy of the app cannot read: open a newer copy.`}
    </span>
  ) : (
    <span data-testid="swarm-sources">
      Where the data is on Swarm comes from the list built into this copy of the app, not from the eth2swarm catalog:{' '}
      {sources.reason}.
      {sources.isMissing && node.replace(/\/+$/, '') !== SWARM_GATEWAY && (
        <>
          {' '}
          The public Swarm gateway has the catalog. It sees which Safe you look at, and {gateway.effect}.{' '}
          <MuiLink component="button" variant="body2" onClick={gateway.choose} sx={{ verticalAlign: 'baseline' }}>
            Use the public gateway
          </MuiLink>
          .
        </>
      )}
    </span>
  )
}

/** On a phone all of the text would fill the screen, on every page: there it is cut to the blocks and their times, and the rest on a tap */
const Text = ({ short, children }: { short: ReactNode; children: ReactNode }): ReactElement => {
  const isPhone = useMediaQuery<Theme>((theme) => theme.breakpoints.down('sm'))
  if (!isPhone) return <>{children}</>

  return (
    <details data-testid="swarm-banner-details">
      <summary>{short}</summary>
      {children}
    </details>
  )
}

const getNote = ({ behind, isFinal }: NewestAccount): string | undefined => {
  if (behind) return `${formatDuration(behind)} behind Ethereum when read`
  return isFinal ? undefined : 'not final yet'
}

/** Says how old the shown state of mainnet is, from when to when its history goes, and which reads failed. */
const SwarmBanner = (): ReactElement | null => {
  const chainId = useChainId()
  const isSwarm = isSwarmChain(chainId)
  const isReadOnly = isReadOnlyChain(chainId)
  const status = useSwarmStatus()
  const router = useRouter()
  const safeAddress = useSafeAddress()
  const newest = useNewestAccount()?.newest
  const freedom = useFreedomSource()
  // Notices depend on the time, and the page may stay open with nothing else that renders them
  useIntervalCounter(60_000)

  if (!isSwarm || !status) return null

  if (status.state === 'connecting') {
    return (
      <div data-testid="swarm-banner">
        <Alert severity="info">
          {status.isRestart &&
            'The part of this page that reads from Swarm stopped answering, so it was started again. '}
          Connecting to Swarm and verifying the Ethereum mainnet state…
        </Alert>
        <FreedomNotice />
      </div>
    )
  }

  if (status.state === 'error' && status.expired) {
    return (
      <div data-testid="swarm-banner">
        <Alert severity="error">
          This copy of the app is too old to check Ethereum mainnet: it could until {formatTime(status.expired)}. Open a
          newer copy. Trying again or choosing another Swarm node does not help. Other networks still work.
        </Alert>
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

  const { base, assetsBase, node, sources, history, expires } = status
  const current = newest?.isUnchanged ? newest : undefined
  const range = history?.safeAddress === safeAddress ? history : undefined
  const failures = Object.values(status.failures)
  const short = (
    <>
      {isReadOnly ? 'Read-only, from' : 'From'} Swarm:{' '}
      {current ? (
        <>
          setup and nonce of the Safe of block{' '}
          <SwarmBlock block={current.block} time={current.timestamp} note={getNote(current)} />, token balances of block{' '}
          <SwarmBlock block={base.block} time={base.timestamp} />
        </>
      ) : (
        <>
          block <SwarmBlock block={base.block} time={base.timestamp} note={base.isHead ? 'not final yet' : undefined} />
        </>
      )}
      {sources.from === 'catalog' && sources.newer.length > 0 && '. There is newer data for a newer copy of this app'}
    </>
  )

  return (
    <div data-testid="swarm-banner">
      <Alert severity="info">
        <Text short={short}>
          {isReadOnly ? 'Read-only, from' : 'From'} Swarm through {node}.{' '}
          {current ? (
            <>
              The owners, threshold, nonce, modules and guard of this Safe are{' '}
              {current.behind ? 'those of' : 'current as of'} block{' '}
              <SwarmBlock block={current.block} time={current.timestamp} note={getNote(current)} />
              : its storage is proven unchanged since block <SwarmBlock block={base.block} time={base.timestamp} />. The
              token balances and all other data are of that {base.snapshotReason ? 'older' : 'earlier'} block.
            </>
          ) : (
            <>
              The owners, threshold, nonce, modules, guard and ETH balance of this Safe are those of Ethereum mainnet at
              block{' '}
              <SwarmBlock block={base.block} time={base.timestamp} note={base.isHead ? 'not final yet' : undefined} />
              {base.snapshotReason
                ? ', not newer ones'
                : `, and are read again every ${freedom ? 'five minutes' : 'minute'} or so`}
              .
              {assetsBase && assetsBase.block !== base.block && (
                <>
                  {' '}
                  The token balances are of block <SwarmBlock block={assetsBase.block} time={assetsBase.timestamp} /> or
                  newer.
                </>
              )}
            </>
          )}{' '}
          The transaction history{' '}
          {range ? (
            <>
              has all details from block <SwarmBlock block={range.block} time={range.timestamp} /> to
            </>
          ) : (
            'goes up to'
          )}{' '}
          block{' '}
          <SwarmBlock
            block={range?.upTo?.block ?? base.lastBlock}
            time={range?.upTo?.timestamp ?? base.lastTimestamp}
          />
          . <SourcesText sources={sources} node={node} />
          {expires !== undefined && ` This copy of the app can check mainnet until ${formatDay(expires)}.`}
        </Text>
      </Alert>
      {base.snapshotReason && (
        <Alert
          severity="warning"
          data-testid="snapshot-notice"
          action={
            <Button size="small" color="inherit" onClick={retrySwarm}>
              Try again
            </Button>
          }
        >
          Everything but the history is from {formatDay(base.timestamp)}, not only what is missing, so that no two
          blocks are mixed: {base.snapshotReason}.
        </Alert>
      )}
      {base.snapshot && <OldStateNotice base={base} />}
      {expires !== undefined && <ExpiryNotice expires={expires} />}
      <FreedomNotice />

      {failures.length > 0 && (
        <Alert
          severity="warning"
          data-testid="swarm-failures"
          action={
            <Button size="small" color="inherit" onClick={retrySwarm}>
              Try again
            </Button>
          }
        >
          <details>
            <summary>
              {failures.length === 1 ? '1 read' : `${failures.length} reads`} from Swarm through {node} failed, so
              balances, tokens or other values may be missing.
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
