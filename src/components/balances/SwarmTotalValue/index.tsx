import type { ReactElement } from 'react'
import { Typography } from '@mui/material'
import type { getHolding, Holding } from '@/hooks/useSwarmPrices'
import { formatTime } from '@/services/ethswarm/format'
import { useSwarmStatus } from '@/services/ethswarm/status'
import { formatCurrency } from '@/utils/formatNumber'

/** The sum of the values in the list of assets, and what it is made of: its balances and prices differ in age */
const SwarmTotalValue = ({ holdings }: { holdings: Array<ReturnType<typeof getHolding>> }): ReactElement | null => {
  const status = useSwarmStatus()
  const counted = holdings.filter(
    (holding): holding is Holding => !!holding && holding !== 'failed' && !holding.isUnsellable,
  )

  if (status?.state !== 'ready' || !counted.length) return null

  const total = counted.reduce((sum, { value }) => sum + value, 0)
  const times = counted.map(({ price }) => price.timestamp)
  const [oldest, newest] = [Math.min(...times), Math.max(...times)].map(formatTime)
  const isLoading = holdings.includes(undefined)
  const missing = holdings.length - counted.length

  return (
    <Typography mt={2} data-testid="swarm-total-value">
      <b>
        Total: {formatCurrency(total, 'usd')}
        {isLoading && ' so far'}
      </b>{' '}
      <Typography component="span" variant="body2" color="text.secondary">
        Balances of {formatTime((status.assetsBase ?? status.base).timestamp)}, at prices of{' '}
        {oldest === newest ? newest : `${oldest} to ${newest}`}.
        {!isLoading && missing > 0 && ` ${missing} of ${holdings.length} assets not counted.`}
      </Typography>
    </Typography>
  )
}

export default SwarmTotalValue
