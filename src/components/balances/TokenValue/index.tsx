import type { ReactElement } from 'react'
import { Skeleton, Tooltip, Typography } from '@mui/material'
import type { Holding } from '@/hooks/useSwarmPrices'
import { formatBlock, formatTime } from '@/services/ethswarm/format'
import { formatCurrency } from '@/utils/formatNumber'

/** What a token is worth, with the source of its price and the time that is from */
const TokenValue = ({ holding }: { holding: Holding | null | undefined }): ReactElement => {
  if (holding === undefined) {
    return (
      <Typography>
        <Skeleton width="80px" />
      </Typography>
    )
  }

  if (!holding) return <Typography color="text.secondary">No price</Typography>

  const { price, value, isUnsellable } = holding
  const details = [
    `1 token is ${formatCurrency(price.usd, 'usd')}, read at block ${formatBlock(price.block)}.`,
    price.source === 'Uniswap' && 'It is the average over half an hour in the token’s largest Uniswap v3 pool.',
    isUnsellable &&
      `The pool holds only ${formatCurrency(price.depth ?? 0, 'usd')}, so this could not be sold there for that much.`,
  ]

  return (
    <Tooltip title={details.filter(Boolean).join(' ')} arrow>
      <div>
        <Typography color={isUnsellable ? 'text.secondary' : undefined} suppressHydrationWarning>
          {formatCurrency(value, 'usd')}
        </Typography>
        <Typography variant="caption" color="text.secondary" component="div">
          {price.source}, {formatTime(price.timestamp)}
          {isUnsellable && ', small pool'}
        </Typography>
      </div>
    </Tooltip>
  )
}

export default TokenValue
