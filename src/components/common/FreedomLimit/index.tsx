import type { ReactElement } from 'react'
import { Typography } from '@mui/material'
import { visuallyHidden } from '@mui/utils'
import useIntervalCounter from '@/hooks/useIntervalCounter'
import type { FreedomUsage } from '@/services/ethswarm/client'
import { useFreedomSource, useFreedomUsage } from '@/services/ethswarm/status'
import css from './styles.module.css'

/** How long after the last read it stays, in ms. While the app reads, the use is told about once a second */
const IDLE_DELAY = 5_000

const formatMegabytes = (bytes: number): string => String(Number((bytes / 1024 ** 2).toFixed(1)))

const formatUsage = ({ reads, maxReads, bytes, maxBytes }: FreedomUsage): string =>
  `${reads} of ${maxReads} reads and ${formatMegabytes(bytes)} of ${formatMegabytes(
    maxBytes,
  )} MB used by this page this minute`

const Limit = ({ waitUntil = 0 }: { waitUntil?: number }): ReactElement => {
  const usage = useFreedomUsage()
  useIntervalCounter(1_000)

  const now = Date.now()
  const secondsLeft = Math.ceil((waitUntil - now) / 1_000)
  // Freedom’s minute and a moment more. A larger number means that the clock was set back
  const isWaiting = secondsLeft > 0 && secondsLeft <= 65
  const isIdle = !isWaiting && Math.abs(now - Math.max(usage?.at ?? 0, waitUntil)) >= IDLE_DELAY

  return (
    // Hidden it keeps its place, so that the page does not jump each time it reads
    <div className={css.container} style={{ visibility: isIdle ? 'hidden' : undefined }} data-testid="freedom-limit">
      {/* The rest changes each second, which nobody wants to have read out */}
      <span role="status" style={visuallyHidden}>
        {isWaiting && 'Waiting for Freedom’s limit, goes on within a minute'}
      </span>
      <Typography variant="caption" component="p" aria-hidden>
        {isWaiting ? (
          <strong>Waiting for Freedom’s limit, goes on in {secondsLeft} s</strong>
        ) : (
          'Reading through Freedom’s Swarm node'
        )}
        {usage && now < usage.until && `: ${formatUsage(usage)}`}
      </Typography>
    </div>
  )
}

/** While Freedom Browser's own node is read from: how much of its limit is used, and how long reads wait for it */
const FreedomLimit = (): ReactElement | null => {
  const source = useFreedomSource()
  return source ? <Limit waitUntil={source.waitUntil} /> : null
}

export default FreedomLimit
