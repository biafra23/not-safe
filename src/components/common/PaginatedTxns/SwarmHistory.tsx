import { type ReactElement, useMemo } from 'react'
import { Alert, Box, Button, Typography } from '@mui/material'
import { TransactionListItemType } from '@safe-global/safe-gateway-typescript-sdk'
import PagePlaceholder from '@/components/common/PagePlaceholder'
import SwarmBlock from '@/components/common/SwarmBlock'
import TxDateLabel from '@/components/transactions/TxDateLabel'
import { TxListGrid } from '@/components/transactions/TxList'
import ExpandableTransactionItem from '@/components/transactions/TxListItem/ExpandableTransactionItem'
import { useHeadOfHistory } from '@/hooks/useSwarmHead'
import { useSwarmHistoryState, useSwarmTransactions } from '@/hooks/useSwarmHistory'
import NoTransactionsIcon from '@/public/images/transactions/no-transactions.svg'
import type { IndexGap, SwarmBase } from '@/services/ethswarm/client'
import { formatBlock, formatDay, formatEstimatedTime, getShownEstimate } from '@/services/ethswarm/format'
import type { HistoryLoader, HistoryState } from '@/services/ethswarm/historyLoader'
import { useSwarmStatus } from '@/services/ethswarm/status'
import SkeletonTxList from './SkeletonTxList'
import UnreadTransaction from './UnreadTransaction'

/** With the times about when they were, as nothing of them could be read */
const describeBlocks = ({ first, last }: IndexGap) =>
  `blocks ${formatBlock(first)} to ${formatBlock(last)} (${formatEstimatedTime(first)} to ${formatEstimatedTime(last)})`

const count = (n: number, one: string, many = `${one}s`) => `${formatBlock(n)} ${n === 1 ? one : many}`

/** Says what is not in the list, what is not verified, and why */
const HistoryEnd = ({ state, onRetry }: { state: HistoryState; onRetry: () => void }): ReactElement => {
  const { items, hasMore, fromBlock, fromTime, indexFirst, olderCount, isOlderUnsure, missing, gaps, unread } = state
  const oldest = items[items.length - 1]
  const oldestMissing = missing[missing.length - 1]
  const isMissingOldest = oldestMissing && (!oldest || oldestMissing.block < oldest.block)

  return (
    <>
      {missing.length > 0 && (
        <Alert
          severity="warning"
          action={
            missing.some(({ mayAppear }) => mayAppear) && (
              <Button color="inherit" size="small" onClick={onRetry} disabled={state.isLoading}>
                Try again
              </Button>
            )
          }
        >
          {count(missing.length, 'transaction is', 'transactions are')} listed without details, as{' '}
          {missing.length === 1 ? 'its block is' : 'their blocks are'} not on this Swarm node. Only the address index
          names {missing.length === 1 ? 'it' : 'them'}, which is not verified, and the times are estimates.
        </Alert>
      )}
      {gaps.length > 0 && (
        <Alert severity="warning">
          Transactions can be missing from this list: the address index on this Swarm node does not cover{' '}
          {gaps.map(describeBlocks).join(', ')}. Reload the app later to check again.
        </Alert>
      )}
      {!hasMore && unread && (
        <Alert severity="warning">
          Older transactions can be missing from this list: this Swarm node did not return the address index of{' '}
          {describeBlocks(unread)}. Reload the app later, or choose another node in the settings.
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
          All since block <SwarmBlock block={fromBlock} time={fromTime} /> is read from verified blocks.{' '}
          {!!olderCount && (
            <>
              This Safe executed{' '}
              <b>
                {count(olderCount, 'transaction')} before {items.length > 0 ? 'the oldest with details' : 'that'}
              </b>
              {isOlderUnsure && ', or since the newest block that can be listed yet'}.{' '}
              {missing.length > 0 &&
                'The number without details differs, as the index also names transactions that only mention this Safe.'}
            </>
          )}{' '}
          {!!indexFirst && !unread && (
            <>
              The address index on this node starts at block <SwarmBlock block={indexFirst} />, so nothing before that
              is listed.{' '}
            </>
          )}
        </Alert>
      )}
      {hasMore && (oldest || oldestMissing) && !state.isLoading && (
        <Typography variant="body2" color="text.secondary" textAlign="center">
          Shown back to {isMissingOldest ? formatEstimatedTime(oldestMissing.block) : formatDay(oldest.timestamp)}.
          {!!olderCount &&
            oldest &&
            ` This Safe executed ${count(olderCount, 'transaction')} before the oldest with details${
              isOlderUnsure ? ', or since the newest block that can be listed yet' : ''
            }.`}
        </Typography>
      )}
    </>
  )
}

/** Of a block with its receipts, in MB, as published for mainnet */
const BLOCK_SIZE = 0.12

const formatSize = (blocks: number) => {
  const size = Math.round(blocks * BLOCK_SIZE)
  return size > 0 ? `about ${size} MB` : 'less than 1 MB'
}

/** Up to where the list goes, what can be missing in the newest blocks, and that these can be dropped from the chain */
const NewestBlocks = ({
  state,
  base,
  upTo,
  loader,
}: {
  state: HistoryState
  base: SwarmBase
  upTo: { block: number; timestamp: number }
  loader: HistoryLoader
}): ReactElement => {
  const { isAutomatic } = useHeadOfHistory(loader)
  const { unlistedCount, headLoading, headError } = state
  // The index of final blocks can have gone past it
  const head = state.head && state.head.block > upTo.block ? state.head : undefined
  const isListed = !!head?.isComplete
  // Where an index named them, the blocks themselves were not read. What could not be read is read again
  const left =
    isListed && head.by === 'blocks'
      ? Math.max(base.block - head.block, 0) + (head.unread?.length ?? 0)
      : base.block - upTo.block

  return (
    <Alert
      severity={unlistedCount ? 'warning' : 'info'}
      data-testid="history-newest"
      action={
        !isAutomatic &&
        !headLoading &&
        left > 0 &&
        (head?.by !== 'index' || state.isHeadLate || head.unread) && (
          <Button color="inherit" size="small" onClick={() => loader.lookAtHead({ kind: 'all' })}>
            Load newest ({formatSize(left)})
          </Button>
        )
      }
    >
      {!!unlistedCount && (
        <>
          <b>{count(unlistedCount, 'newer transaction')}</b> of this Safe {unlistedCount === 1 ? 'is' : 'are'} not
          listed yet.{' '}
        </>
      )}
      {isListed ? (
        <>
          This list goes up to block <SwarmBlock block={head.block} time={head.timestamp} />. What is marked as not
          final yet can still be dropped from the chain, and goes from this list then.{' '}
          {head.by === 'index'
            ? 'What reaches this Safe only through another contract is listed once it is final: ETH that a contract sends, and transactions that a contract has this Safe execute.'
            : 'ETH that a contract sends is listed only where this Safe logs it, as Safes do since version 1.3.0.'}
        </>
      ) : (
        <>
          This list goes up to block <SwarmBlock block={upTo.block} time={upTo.timestamp} />, as only final blocks are
          in the index.{' '}
          {head && (
            <>
              Of the newer ones, only those from block <SwarmBlock block={head.from} /> to block{' '}
              <SwarmBlock block={head.block} time={head.timestamp} /> were looked at.{' '}
            </>
          )}
          {!headLoading && 'Newer ones are added while this page is open.'}
        </>
      )}
      {head?.unread && ' Some of the newest blocks or transactions could not be read, so more can be missing.'}
      {headLoading && (
        <>
          {' '}
          Reading the newest blocks
          {headLoading.total ? `: ${headLoading.done} of ${headLoading.total}` : ''}…
        </>
      )}
      {headError && !headLoading && <> The newest blocks could not be read: {headError.message}.</>}
    </Alert>
  )
}

/** Below a transaction in a block that the chain can still drop */
const NotFinal = ({ block, time }: { block: number; time: number }): ReactElement => (
  <Typography variant="caption" color="warning.main" component="p" ml={2} mb={1} data-testid="not-final">
    Not final yet: block <SwarmBlock block={block} time={time} />
  </Typography>
)

/** `timestamp` is in ms, and only about right for one that could not be read */
type Row = { key: string; block: number; timestamp: number; isEstimate: boolean; content: ReactElement }

/** Those that are not verified never stand under the day of one that is, even if it is the same */
const isNewDay = (row: Row, previous?: Row) =>
  row.isEstimate !== previous?.isEstimate ||
  new Date(row.timestamp).toDateString() !== new Date(previous.timestamp).toDateString()

/** The history of a Safe on mainnet: executed transactions and what was received, newest first and page by page */
const SwarmHistory = (): ReactElement | null => {
  const status = useSwarmStatus()
  const { loader, state } = useSwarmHistoryState()
  const transactions = useSwarmTransactions(state)

  const items = state?.items
  const missing = state?.missing
  // Those in the index are final as well
  const finalBlock = state?.head && Math.max(state.head.finalBlock, state.upTo?.block ?? 0)
  const list = useMemo(() => {
    const read = transactions.map((tx, i): Row => {
      const { id, timestamp } = tx.transaction
      const block = items?.[i]?.block ?? 0
      const content = (
        <>
          <ExpandableTransactionItem item={tx} txDetails={tx.details} isExpanded={false} />
          {finalBlock !== undefined && block > finalBlock && <NotFinal block={block} time={timestamp / 1000} />}
        </>
      )
      return { key: id, block, timestamp, isEstimate: false, content }
    })
    const unread = (missing ?? []).map((place): Row => {
      const { block, slot } = place
      const timestamp = getShownEstimate(block).time * 1000
      return {
        ...{ key: `${block}-${slot}`, block, timestamp, isEstimate: true },
        content: <UnreadTransaction place={place} />,
      }
    })
    // Both are newest first already, and a block is read as a whole or not at all
    const rows = [...read, ...unread].sort((a, b) => b.block - a.block)
    return rows.map((row, i) => (
      <Box key={row.key} display="contents">
        {isNewDay(row, rows[i - 1]) && (
          <TxDateLabel
            item={{ type: TransactionListItemType.DATE_LABEL, timestamp: row.timestamp }}
            isEstimate={row.isEstimate}
          />
        )}
        {row.content}
      </Box>
    ))
  }, [transactions, items, missing, finalBlock])

  // The banner on top of the page says why when it could not connect
  if (status?.state === 'error') return null
  if (status?.state !== 'ready' || !loader || !state) return <SkeletonTxList />

  const { base } = status
  const { isLoading, error, hasMore, newerCount } = state
  const upTo = state.upTo ?? { block: base.lastBlock, timestamp: base.lastTimestamp }

  return (
    <Box data-testid="swarm-history" display="flex" flexDirection="column" gap={2}>
      {newerCount > 0 && (
        <Alert severity="warning">
          {count(newerCount, 'transaction was', 'transactions were')} executed after block{' '}
          <SwarmBlock block={base.block} time={base.timestamp} />. The owners, the threshold, the nonce and the token
          balances in this app are from before, so they may have changed.
        </Alert>
      )}

      {base.block > upTo.block && <NewestBlocks state={state} base={base} upTo={upTo} loader={loader} />}

      <TxListGrid>{list}</TxListGrid>

      {!list.length && !isLoading && !hasMore && (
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
          {!list.length && <SkeletonTxList />}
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
