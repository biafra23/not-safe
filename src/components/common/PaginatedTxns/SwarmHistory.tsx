import { type ReactElement, useMemo } from 'react'
import { Alert, Box, Button, Typography } from '@mui/material'
import { TransactionListItemType } from '@safe-global/safe-gateway-typescript-sdk'
import PagePlaceholder from '@/components/common/PagePlaceholder'
import SwarmBlock from '@/components/common/SwarmBlock'
import TxDateLabel from '@/components/transactions/TxDateLabel'
import { TxListGrid } from '@/components/transactions/TxList'
import ExpandableTransactionItem from '@/components/transactions/TxListItem/ExpandableTransactionItem'
import { useSwarmHistoryState, useSwarmTransactions } from '@/hooks/useSwarmHistory'
import NoTransactionsIcon from '@/public/images/transactions/no-transactions.svg'
import { formatBlock, formatDay } from '@/services/ethswarm/format'
import type { HistoryState } from '@/services/ethswarm/historyLoader'
import { useSwarmStatus } from '@/services/ethswarm/status'
import type { DetailedTransaction } from '@/utils/transaction-guards'
import SkeletonTxList from './SkeletonTxList'

const count = (n: number, one: string, many = `${one}s`) => `${formatBlock(n)} ${n === 1 ? one : many}`

/** Says what is not in the list, and why */
const HistoryEnd = ({ state, onRetry }: { state: HistoryState; onRetry: () => void }): ReactElement => {
  const { items, hasMore, fromBlock, fromTime, olderCount, missing, reach } = state
  const oldest = items[items.length - 1]
  const blocksFirst = reach?.blocks[reach.blocks.length - 1]?.first

  return (
    <>
      {missing.length > 0 && (
        <Alert
          severity="warning"
          action={
            missing.some(({ isOnNode }) => isOnNode) && (
              <Button color="inherit" size="small" onClick={onRetry} disabled={state.isLoading}>
                Try again
              </Button>
            )
          }
        >
          {count(missing.length, 'transaction')} of this Safe, or that moved its tokens, cannot be shown: the{' '}
          {missing.length === 1 ? 'block' : 'blocks'} could not be read from this Swarm node (
          <SwarmBlock block={missing[missing.length - 1].block} />
          {missing.length > 1 && (
            <>
              {' '}
              to <SwarmBlock block={missing[0].block} />
            </>
          )}
          ).
          {blocksFirst !== undefined && (
            <>
              {' '}
              Its oldest is block <SwarmBlock block={blocksFirst} />.
            </>
          )}
        </Alert>
      )}
      {state.unreadableCount > 0 && (
        <Alert severity="warning">
          {count(state.unreadableCount, 'event')} that this Safe logged cannot be shown, as{' '}
          {state.unreadableCount === 1 ? 'it does' : 'they do'} not have the form of a Safe’s events.
        </Alert>
      )}
      {!hasMore && fromBlock !== undefined && (
        <Alert severity="info">
          This is all since block <SwarmBlock block={fromBlock} time={fromTime} />, where the history on Swarm starts.{' '}
          {!!olderCount && (
            <>
              This Safe executed <b>{count(olderCount, 'transaction')} before what is shown</b>.
            </>
          )}
        </Alert>
      )}
      {hasMore && oldest && !state.isLoading && (
        <Typography variant="body2" color="text.secondary" textAlign="center">
          Shown back to {formatDay(oldest.timestamp)}.
          {!!olderCount && ` This Safe executed ${count(olderCount, 'more transaction')} before.`}
        </Typography>
      )}
    </>
  )
}

const isNewDay = (tx: DetailedTransaction, previous?: DetailedTransaction) =>
  new Date(tx.transaction.timestamp).toDateString() !==
  (previous && new Date(previous.transaction.timestamp).toDateString())

/** The history of a Safe on mainnet: executed transactions and what was received, newest first and page by page */
const SwarmHistory = (): ReactElement | null => {
  const status = useSwarmStatus()
  const { loader, state } = useSwarmHistoryState()
  const transactions = useSwarmTransactions(state)

  const list = useMemo(
    () =>
      transactions.map((tx, i) => {
        const { id, timestamp } = tx.transaction
        return (
          <Box key={id} display="contents">
            {isNewDay(tx, transactions[i - 1]) && (
              <TxDateLabel item={{ type: TransactionListItemType.DATE_LABEL, timestamp }} />
            )}
            <ExpandableTransactionItem item={tx} txDetails={tx.details} isExpanded={false} />
          </Box>
        )
      }),
    [transactions],
  )

  // The banner on top of the page says why when it could not connect
  if (status?.state === 'error') return null
  if (status?.state !== 'ready' || !loader || !state) return <SkeletonTxList />

  const { base } = status
  const { isLoading, error, hasMore, items, newerCount } = state

  return (
    <Box data-testid="swarm-history" display="flex" flexDirection="column" gap={2}>
      {newerCount > 0 && (
        <Alert severity="warning">
          {count(newerCount, 'transaction was', 'transactions were')} executed after block{' '}
          <SwarmBlock block={base.block} time={base.timestamp} />. The owners, the threshold, the nonce and the token
          balances in this app are from before, so they may have changed.
        </Alert>
      )}

      <TxListGrid>{list}</TxListGrid>

      {!items.length && !isLoading && !hasMore && (
        <PagePlaceholder img={<NoTransactionsIcon />} text="No transactions in this period" />
      )}

      <HistoryEnd state={state} onRetry={loader.loadMissing} />

      {error && (
        <Alert severity="error">
          The history could not be read further: {error.message}. What is shown was read and verified before.
          {error.name === 'VerifyError' &&
            ' What this node gives does not match the verified blocks. Nothing older is shown until it does.'}
        </Alert>
      )}

      {isLoading ? (
        <>
          <Typography variant="body2" color="text.secondary" textAlign="center">
            Reading from Swarm and verifying in your browser…
          </Typography>
          {!items.length && <SkeletonTxList />}
        </>
      ) : (
        hasMore && (
          <Button variant="outlined" onClick={loader.loadMore} sx={{ alignSelf: 'center' }}>
            {error ? 'Try again' : 'Show older transactions'}
          </Button>
        )
      )}
    </Box>
  )
}

export default SwarmHistory
