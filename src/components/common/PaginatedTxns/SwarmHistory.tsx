import type { ReactElement } from 'react'
import { Alert, Box, Paper, Typography } from '@mui/material'
import { formatEther } from 'ethers/lib/utils'
import EthHashInfo from '@/components/common/EthHashInfo'
import { useCurrentChain } from '@/hooks/useChains'
import useSafeAddress from '@/hooks/useSafeAddress'
import { MAX_RECEIVED } from '@/services/ethswarm/history'
import { formatBlock, formatDay, formatTime } from '@/services/ethswarm/format'
import { useSwarmStatus } from '@/services/ethswarm/status'
import { getBlockExplorerLink } from '@/utils/chains'
import { formatDateTime } from '@/utils/date'
import { shortenAddress } from '@/utils/formatters'

/** On mainnet, above the executed transactions: which period they are from, how many are older, and ETH received */
const SwarmHistory = ({ isLoading }: { isLoading: boolean }): ReactElement | null => {
  const status = useSwarmStatus()
  const safeAddress = useSafeAddress()
  const chain = useCurrentChain()

  if (status?.state !== 'ready') return null

  const { base } = status
  const history = status.history?.safeAddress === safeAddress ? status.history : undefined
  const isCut = !!history && history.block > base.firstBlock

  return (
    <Box mb={2} data-testid="swarm-history">
      {history && (
        <Alert severity="info">
          This list covers {formatDay(history.timestamp)} to {formatTime(base.lastTimestamp)}. Reload the page for newer
          transactions.{' '}
          {history.olderCount === undefined && 'Older transactions are not shown: only the newest are loaded. '}
          {!!history.olderCount && (
            <>
              <b>
                {history.olderCount === 1
                  ? '1 older transaction of this Safe is'
                  : `${history.olderCount} older transactions of this Safe are`}{' '}
                not shown
              </b>
              {isCut ? ': only the newest are loaded. ' : ', because the blocks on Swarm start on that day. '}
            </>
          )}
          Received tokens are not listed, nor is ETH received by Safes older than version 1.3.0.
        </Alert>
      )}

      {history && history.newerCount > 0 && (
        <Alert severity="warning">
          {history.newerCount === 1
            ? '1 transaction was executed after '
            : `${history.newerCount} transactions were executed after `}
          block {formatBlock(base.block)} ({formatTime(base.timestamp)}). The owners, the threshold, the nonce and the
          token balances in this app are from before, so they may have changed.
        </Alert>
      )}

      {isLoading && (
        <Alert severity="info">
          Reading the history from Swarm and verifying it in your browser. This can take a minute or two.
        </Alert>
      )}

      {history && history.received.length > 0 && (
        <Paper sx={{ p: 2, mt: 2 }}>
          <Typography fontWeight={700} mb={1}>
            Received ETH{history.received.length === MAX_RECEIVED && ` (newest ${MAX_RECEIVED})`}
          </Typography>
          {history.received.map(({ id, txHash, from, value, timestamp }) => {
            const link = chain && getBlockExplorerLink(chain, txHash)
            return (
              <Box key={id} display="flex" flexWrap="wrap" alignItems="center" gap={2} py={1}>
                <Typography minWidth="12em">{formatDateTime(timestamp * 1000)}</Typography>
                <Typography minWidth="8em" fontWeight={700}>
                  {formatEther(value)} ETH
                </Typography>
                <EthHashInfo address={from} shortAddress showCopyButton avatarSize={24} />
                {link && (
                  <a href={link.href} target="_blank" rel="noreferrer">
                    {shortenAddress(txHash)}
                  </a>
                )}
              </Box>
            )
          })}
        </Paper>
      )}
    </Box>
  )
}

export default SwarmHistory
