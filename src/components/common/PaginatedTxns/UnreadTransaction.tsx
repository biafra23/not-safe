import type { ReactElement } from 'react'
import { Box, Typography } from '@mui/material'
import { ROLE } from '@/services/ethswarm/activity'
import { formatBlock, formatEstimatedTime } from '@/services/ethswarm/format'
import type { MissingPlace } from '@/services/ethswarm/historyLoader'

/** All that the index says about a transaction. It does not say what happened */
const describeRoles = (roles: number): string => {
  const parts = [
    roles & ROLE.TO && 'was called directly',
    roles & ROLE.TRACE && !(roles & ROLE.TO) && 'was called by another contract',
    roles & ROLE.EMITTER && 'logged an event',
    roles & ROLE.TOPIC && 'is named in an event',
  ].filter(Boolean)
  return `This Safe ${parts.join(', ')}.`
}

/** A transaction whose block could not be read. It must not look like a verified one, so it has no amount and no link */
const UnreadTransaction = ({ place }: { place: MissingPlace }): ReactElement => {
  const { block, slot, roles } = place
  return (
    <Box
      data-testid="unread-transaction"
      sx={{ border: '1px dashed', borderColor: 'border.main', borderRadius: 1, px: 2, py: 1, color: 'text.secondary' }}
    >
      <Typography variant="body2">
        <b>Not verified, no details</b> · {formatEstimatedTime(block)}
      </Typography>
      <Typography variant="caption">
        Block {formatBlock(block)}, transaction {slot} in it. {describeRoles(roles)}
      </Typography>
    </Box>
  )
}

export default UnreadTransaction
