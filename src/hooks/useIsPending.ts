import { useAppSelector } from '@/store'
import { selectPendingTxById } from '@/store/pendingTxsSlice'
import { selectTxFromHistory } from '@/store/txHistorySlice'

const useIsPending = (txId: string): boolean => {
  const pendingTx = useAppSelector((state) => selectPendingTxById(state, txId))
  // One that is executed is kept as pending until its block is final
  const isExecuted = useAppSelector((state) => !!pendingTx && !!selectTxFromHistory(state, txId))
  return !!pendingTx && !isExecuted
}

export default useIsPending
