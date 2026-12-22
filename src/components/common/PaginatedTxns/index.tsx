import { type ReactElement, useEffect, useState } from 'react'
import { Box } from '@mui/material'
import TxList from '@/components/transactions/TxList'
import ErrorMessage from '@/components/tx/ErrorMessage'
import type useTxHistory from '@/hooks/useTxHistory'
import useTxQueue from '@/hooks/useTxQueue'
import PagePlaceholder from '../PagePlaceholder'
import SkeletonTxList from './SkeletonTxList'
import NoTransactionsIcon from '@/public/images/transactions/no-transactions.svg'
import { useHasPendingTxs } from '@/hooks/usePendingTxs'
import useSafeInfo from '@/hooks/useSafeInfo'
import useChainId from '@/hooks/useChainId'
import { useAppSelector } from '@/store'
import { selectTxHistory } from '@/store/txHistorySlice'
import SwarmHistory from './SwarmHistory'
import { isSwarmChain } from '@/services/ethswarm'

const NoQueuedTxns = () => {
  return <PagePlaceholder img={<NoTransactionsIcon />} text="Queued transactions will appear here" />
}

const TxPage = ({
  useTxns,
}: {
  useTxns: typeof useTxHistory | typeof useTxQueue
  onNextPage?: (pageUrl: string) => void
}): ReactElement => {
  const { data, error, loading } = useTxns()
  const isQueue = useTxns === useTxQueue
  const hasPending = useHasPendingTxs()
  const chainId = useChainId()
  const history = useAppSelector(selectTxHistory)
  const isSwarmHistory = !isQueue && isSwarmChain(chainId)
  // Not while it loads or after it failed
  const isHistoryEmpty = isSwarmHistory && !loading && !history.error && !!history.data && data?.length === 0

  return (
    <>
      {isSwarmHistory && <SwarmHistory isLoading={loading} />}

      {data && data.length > 0 && <TxList items={data} />}

      {isQueue && data?.length === 0 && !hasPending && <NoQueuedTxns />}

      {isHistoryEmpty && (
        <PagePlaceholder img={<NoTransactionsIcon />} text="No executed transactions in this period" />
      )}

      {error && <ErrorMessage>Error loading transactions</ErrorMessage>}

      {/* No skeletons for pending as they are shown above the queue which has them */}
      {loading && !hasPending && <SkeletonTxList />}
    </>
  )
}

const PaginatedTxns = ({ useTxns }: { useTxns: typeof useTxHistory | typeof useTxQueue }): ReactElement => {
  const [pages, setPages] = useState<string[]>([''])
  const { safeAddress, safe } = useSafeInfo()

  // Reset the pages when the Safe Account or filter changes
  useEffect(() => {
    setPages([''])
  }, [safe.chainId, safeAddress, useTxns])

  return (
    <Box position="relative">
      {pages.map((pageUrl, index) => (
        <TxPage key={pageUrl} useTxns={useTxns} />
      ))}
    </Box>
  )
}

export default PaginatedTxns
