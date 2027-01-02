import { type TransactionSummary } from '@safe-global/safe-gateway-typescript-sdk'
import { useAppSelector } from '@/store'
import { selectPendingTxIdsBySafe } from '@/store/pendingTxsSlice'
import { selectTxHistory } from '@/store/txHistorySlice'
import { normalizeTxId } from '@/utils/tx-id'
import isEqual from 'lodash/isEqual'
import { useMemo } from 'react'
import useSafeInfo from './useSafeInfo'

const usePendingTxIds = (): Array<TransactionSummary['id']> => {
  const { safe, safeAddress } = useSafeInfo()
  const { chainId } = safe
  const ids = useAppSelector((state) => selectPendingTxIdsBySafe(state, chainId, safeAddress), isEqual)
  const history = useAppSelector(selectTxHistory).data
  // One that is executed is kept as pending until its block is final
  return useMemo(() => {
    if (!ids.length || !history) return ids
    const executed = new Set(Object.keys(history).map(normalizeTxId))
    return ids.filter((id) => !executed.has(normalizeTxId(id)))
  }, [ids, history])
}

export const useHasPendingTxs = (): boolean => {
  const pendingIds = usePendingTxIds()
  return pendingIds.length > 0
}
