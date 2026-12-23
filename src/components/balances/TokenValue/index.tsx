import type { ReactElement } from 'react'
import { Skeleton, Tooltip, Typography } from '@mui/material'
import { useBlockText } from '@/components/common/SwarmBlock'
import type { getHolding } from '@/hooks/useSwarmPrices'
import { formatTime } from '@/services/ethswarm/format'
import { formatCurrency } from '@/utils/formatNumber'

/** Many tokens cost far less than a cent */
const formatPrice = (usd: number): string =>
  usd < 1
    ? `${new Intl.NumberFormat(undefined, { maximumSignificantDigits: 3 }).format(usd)} USD`
    : formatCurrency(usd, 'usd')

type Holding = Exclude<ReturnType<typeof getHolding>, 'failed' | null | undefined>

const PricedValue = ({ holding }: { holding: Holding }): ReactElement => {
  const { price, value, isUnsellable } = holding
  const block = useBlockText(price.block)
  const details = [
    `1 token is ${formatPrice(price.usd)}, read at block ${block}.`,
    price.source === 'Uniswap' && 'It is the average over half an hour in a large Uniswap v3 pool of the token.',
    isUnsellable &&
      (price.proceeds == null
        ? 'It could not be checked what the pool would pay for all of it, so it is not in the total.'
        : `The pool would pay only ${formatCurrency(price.proceeds, 'usd')} for all of it, so it is not in the total.`),
  ]

  return (
    <Tooltip title={details.filter(Boolean).join(' ')} arrow>
      <div>
        <Typography color={isUnsellable ? 'text.secondary' : undefined} suppressHydrationWarning>
          {formatCurrency(value, 'usd')}
        </Typography>
        <Typography variant="caption" color="text.secondary" component="div">
          {price.source}, {formatTime(price.timestamp)}
          {isUnsellable && (price.proceeds == null ? ', not checked' : ', small pool')}
        </Typography>
      </div>
    </Tooltip>
  )
}

/** What a token is worth, with the source of its price and the time that is from */
const TokenValue = ({ holding }: { holding: ReturnType<typeof getHolding> }): ReactElement => {
  if (holding === undefined) {
    return (
      <Typography>
        <Skeleton width="80px" />
      </Typography>
    )
  }

  if (holding === 'failed') return <Typography color="text.secondary">Could not be read</Typography>
  if (!holding) return <Typography color="text.secondary">No price</Typography>

  return <PricedValue holding={holding} />
}

export default TokenValue
