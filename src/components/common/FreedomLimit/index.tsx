import type { ReactElement } from 'react'
import { Typography } from '@mui/material'
import useIntervalCounter from '@/hooks/useIntervalCounter'
import type { FreedomUsage } from '@/services/ethswarm/client'
import { useFreedomSource, useFreedomUsage } from '@/services/ethswarm/status'
import css from './styles.module.css'

/** How long after the last read it stays, in ms. While the app reads, the use is told about once a second */
const IDLE_DELAY = 5_000

const formatMegabytes = (bytes: number): string => String(Number((bytes / 1024 ** 2).toFixed(1)))

const formatUsage = ({ reads, maxReads, bytes, maxBytes }: FreedomUsage): string =>
  `${reads} of ${maxReads} reads and ${formatMegabytes(bytes)} of ${formatMegabytes(maxBytes)} MB used this minute`

const Limit = ({ waitUntil = 0 }: { waitUntil?: number }): ReactElement | null => {
  const usage = useFreedomUsage()
  useIntervalCounter(1_000)

  const now = Date.now()
  const secondsLeft = Math.ceil((waitUntil - now) / 1_000)
  const isWaiting = secondsLeft > 0
  const busyAt = Math.max(usage?.at ?? 0, waitUntil)
  if (!isWaiting && now - busyAt >= IDLE_DELAY) return null

  return (
    // It changes each second, which nobody wants to have read out
    <div className={css.container} aria-live="off" data-testid="freedom-limit">
      <Typography variant="caption" component="p">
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
