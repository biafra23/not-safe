import { useEffect, useRef } from 'react'
import useMediaQuery from '@mui/material/useMediaQuery'
import { useTheme } from '@mui/material/styles'
import isEqual from 'lodash/isEqual'
import useSafeInfo from '@/hooks/useSafeInfo'
import { useSwarmHistoryState } from '@/hooks/useSwarmHistory'
import { useAppDispatch, useAppSelector } from '@/store'
import { selectAddedTxs } from '@/store/addedTxsSlice'
import { clearPendingTx, selectPendingTxIdsBySafe, selectPendingTxs } from '@/store/pendingTxsSlice'
import type { HistoryLoader } from '@/services/ethswarm/historyLoader'
import { useFreedomSource, useSwarmStatus } from '@/services/ethswarm/status'
import { TxEvent, txDispatch } from '@/services/tx/txEvents'
import { buildMultisigTxId } from '@/utils/tx-id'

/** The block that is shown, unless it is an older one: nothing goes on by itself from that */
const useNewestBase = () => {
  const status = useSwarmStatus()
  return status?.state === 'ready' && !status.base.snapshotReason ? status.base : undefined
}

/**
 * Whether the newest blocks are read without being asked to. It takes 10 MB and more where their publisher has no index of
 * them, which is for the user to say on a phone, where data is to be saved, and where Freedom Browser limits it
 */
const useIsAutomatic = (): boolean => {
  const isLimited = !!useFreedomSource()
  const { breakpoints } = useTheme()
  const isWide = useMediaQuery(breakpoints.up('md'), { noSsr: true })
  const { connection } = navigator as { connection?: { saveData?: boolean } }
  return isWide && !isLimited && !connection?.saveData
}

/** Looks for the newest transactions of the open Safe, again at each newer block, for as long as the history is open */
export const useHeadOfHistory = (loader?: HistoryLoader): { isAutomatic: boolean } => {
  const base = useNewestBase()
  const isAutomatic = useIsAutomatic()
  const blockHash = base && base.block > base.lastBlock ? base.blockHash : undefined

  useEffect(() => {
    if (blockHash) loader?.lookAtHead({ kind: isAutomatic ? 'all' : 'index' })
  }, [loader, blockHash, isAutomatic])
  useEffect(() => () => loader?.stopHead(), [loader])

  return { isAutomatic }
}

/**
 * On every page of the app: looks for a transaction that was sent from this browser, once the Safe has used its nonce, and
 * whether the newest ones that are listed are still in the chain
 */
export const useSentTransactions = () => {
  const { safe, safeAddress } = useSafeInfo()
  const { chainId, nonce } = safe
  const { loader, state } = useSwarmHistoryState()
  const pendingIds = useAppSelector((state) => selectPendingTxIdsBySafe(state, chainId, safeAddress), isEqual)
  const addedTxs = useAppSelector((state) => selectAddedTxs(state, chainId, safeAddress), isEqual)
  const blockHash = useNewestBase()?.blockHash
  const dispatch = useAppDispatch()

  const finalUpTo = state?.upTo?.block ?? 0
  // Of a final block. One with a lower nonce was executed before, so it is not in the newest blocks
  const finalNonce = Math.max(
    -1,
    ...(state?.items ?? []).map((item) =>
      item.kind === 'execution' && item.block <= finalUpTo ? item.call?.safeTx?.nonce ?? -1 : -1,
    ),
  )
  // Before the first page is read, it can be on that
  const sent =
    loader &&
    state?.hasFirstPage &&
    Object.entries(addedTxs ?? {}).find(
      ([safeTxHash, tx]) =>
        tx.data.nonce < nonce &&
        tx.data.nonce > finalNonce &&
        pendingIds.includes(buildMultisigTxId(safeAddress, safeTxHash)) &&
        !state?.notFound?.includes(safeTxHash) &&
        // Another one can have used its nonce
        !state?.items.some(
          (item) =>
            item.kind === 'execution' && (item.safeTxHash === safeTxHash || item.call?.safeTx?.nonce === tx.data.nonce),
        ),
    )
  const [sentHash, sentNonce] = sent ? [sent[0], sent[1].data.nonce] : []

  useEffect(() => {
    if (blockHash)
      loader?.lookAtHead(sentHash ? { kind: 'find', safeTxHash: sentHash, nonce: sentNonce } : { kind: 'check' })
  }, [loader, blockHash, sentHash, sentNonce])
  useEffect(() => () => loader?.stopHead(true), [loader])

  // One that failed, or whose nonce another one used, does not come any more. One that went through is found elsewhere
  const finalBlock = Math.max(state?.head?.finalBlock ?? 0, finalUpTo)
  const over = Object.entries(addedTxs ?? {}).flatMap(([safeTxHash, tx]) => {
    const txId = buildMultisigTxId(safeAddress, safeTxHash)
    const execution =
      pendingIds.includes(txId) &&
      state?.items.find(
        (item) =>
          item.kind === 'execution' &&
          item.block <= finalBlock &&
          (item.safeTxHash === safeTxHash ? !item.isSuccess : item.call?.safeTx?.nonce === tx.data.nonce),
      )
    return execution
      ? [`${txId} ${'safeTxHash' in execution && execution.safeTxHash === safeTxHash ? 'failed' : 'replaced'}`]
      : []
  })
  const overIds = over.join()
  const pendingTxs = useAppSelector(selectPendingTxs)
  const groupKeys = useRef<Record<string, string | undefined>>({})
  groupKeys.current = Object.fromEntries(pendingIds.map((id) => [id, pendingTxs[id]?.groupKey]))
  useEffect(() => {
    if (!overIds) return
    overIds.split(',').forEach((entry) => {
      const [txId, end] = entry.split(' ')
      const error = new Error(end === 'failed' ? 'It was executed and failed' : 'Another transaction used its nonce')
      // For the notification, and for the screen that waits for it
      txDispatch(TxEvent.FAILED, { txId, groupKey: groupKeys.current[txId], error })
      dispatch(clearPendingTx({ txId }))
    })
  }, [overIds, dispatch])
}
