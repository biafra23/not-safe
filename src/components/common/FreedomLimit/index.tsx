import { type ReactElement, useContext } from 'react'
import { useRouter } from 'next/router'
import classnames from 'classnames'
import { Typography } from '@mui/material'
import { visuallyHidden } from '@mui/utils'
import { AppRoutes } from '@/config/routes'
import { TxModalContext } from '@/components/tx-flow'
import useIntervalCounter from '@/hooks/useIntervalCounter'
import type { FreedomUsage } from '@/services/ethswarm/client'
import { useFreedomSource, useFreedomUsage } from '@/services/ethswarm/status'
import css from './styles.module.css'

/** How long after the last read it stays, in ms. While the app reads, the use is told about once a second */
const IDLE_DELAY = 5_000

const formatMegabytes = (bytes: number): string => String(Number((bytes / 1024 ** 2).toFixed(1)))

const formatUsage = ({ reads, maxReads, bytes, maxBytes }: FreedomUsage): string =>
  `${reads} of ${maxReads} reads and ${formatMegabytes(bytes)} of ${formatMegabytes(maxBytes)} MB used`

const Limit = ({ waitUntil = 0 }: { waitUntil?: number }): ReactElement => {
  const usage = useFreedomUsage()
  const { txFlow } = useContext(TxModalContext)
  // The page for the transactions of WalletConnect has the same dialog, but opens it itself
  const { pathname } = useRouter()
  const isInDialog = !!txFlow || pathname === AppRoutes.walletConnect.transaction
  useIntervalCounter(1_000)

  const now = Date.now()
  const secondsLeft = Math.ceil((waitUntil - now) / 1_000)
  // Freedom’s minute and a moment more. A larger number means that the clock was set back
  const isWaiting = secondsLeft > 0 && secondsLeft <= 65
  const isBusy = (at = 0) => Math.abs(now - at) < IDLE_DELAY
  const isIdle = !isWaiting && !isBusy(usage?.at) && !isBusy(waitUntil)

  return (
    <>
      {/* Read out once: the line itself changes each second */}
      <span role="status" style={visuallyHidden}>
        {isWaiting && 'Waiting for Freedom’s limit, goes on within a minute'}
      </span>
      {/* Hidden it keeps its place, so that the page does not jump each time it reads */}
      <div
        className={classnames(css.container, { [css.aboveDialog]: isInDialog })}
        style={{ visibility: isIdle ? 'hidden' : undefined }}
        aria-live="off"
        data-testid="freedom-limit"
      >
        <Typography variant="caption" component="p">
          {isWaiting ? (
            <strong>Waiting for Freedom’s limit, goes on in {secondsLeft} s</strong>
          ) : (
            'Reading through Freedom’s Swarm node'
          )}
          {/* Other tabs may have used it too when reads wait */}
          {usage && now < usage.until && `: ${formatUsage(usage)}${isWaiting ? '' : ' by this page'} this minute`}
        </Typography>
      </div>
    </>
  )
}

/** While Freedom Browser's own node is read from: how much of its limit is used, and how long reads wait for it */
const FreedomLimit = (): ReactElement | null => {
  const source = useFreedomSource()
  return source ? <Limit waitUntil={source.waitUntil} /> : null
}

export default FreedomLimit
