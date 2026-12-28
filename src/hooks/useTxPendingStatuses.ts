import { useAppDispatch, useAppSelector } from '@/store'
import { clearPendingTx, setPendingTx, selectPendingTxs, PendingStatus } from '@/store/pendingTxsSlice'
import { useEffect, useMemo, useRef } from 'react'
import { txDispatch, TxEvent, txSubscribe } from '@/services/tx/txEvents'
import useChainId from './useChainId'
import { waitForRelayedTx, waitForTx } from '@/services/tx/txMonitor'
import { useWeb3ReadOnly } from '@/hooks/wallets/web3'
import useTxHistory from './useTxHistory'
import { type DetailedTransaction, isMultisigExecutionInfo, isTransactionListItem } from '@/utils/transaction-guards'
import useSafeInfo from './useSafeInfo'
import { isSwarmChain } from '@/services/ethswarm'
import { useSwarmStatus } from '@/services/ethswarm/status'
import { useSwarmHistoryState } from '@/hooks/useSwarmHistory'
import { selectAddedTxs } from '@/store/addedTxsSlice'
import { buildMultisigTxId, normalizeTxId } from '@/utils/tx-id'
import { BigNumber } from 'ethers'
import isEqual from 'lodash/isEqual'

const pendingStatuses: Partial<Record<TxEvent, PendingStatus | null>> = {
  [TxEvent.SIGNATURE_PROPOSED]: null,
  [TxEvent.EXECUTING]: PendingStatus.SUBMITTING,
  [TxEvent.PROCESSING]: PendingStatus.PROCESSING,
  [TxEvent.PROCESSED]: PendingStatus.INDEXING,
  [TxEvent.RELAYING]: PendingStatus.RELAYING,
  [TxEvent.SUCCESS]: null,
  [TxEvent.REVERTED]: null,
  [TxEvent.FAILED]: null,
}

const useTxMonitor = (): void => {
  const chainId = useChainId()
  const pendingTxs = useAppSelector(selectPendingTxs)
  const pendingTxEntriesOnChain = Object.entries(pendingTxs).filter(([, pendingTx]) => pendingTx.chainId === chainId)
  const provider = useWeb3ReadOnly()

  // Prevent `waitForTx` from monitoring the same tx more than once
  const monitoredTxs = useRef<{ [txId: string]: boolean }>({})

  // Monitor pending transaction mining/validating progress
  useEffect(() => {
    // State from Swarm stands still: a transaction that is pending there would wait forever
    if (!provider || !pendingTxEntriesOnChain || isSwarmChain(chainId)) {
      return
    }

    for (const [txId, { txHash, status, taskId, safeAddress }] of pendingTxEntriesOnChain) {
      const isProcessing = status === PendingStatus.PROCESSING && txHash !== undefined
      const isMonitored = monitoredTxs.current[txId]
      const isRelaying = status === PendingStatus.RELAYING && taskId !== undefined

      if (!(isProcessing || isRelaying) || isMonitored) {
        continue
      }

      monitoredTxs.current[txId] = true

      if (isProcessing) {
        waitForTx(provider, txId, txHash)
        continue
      }

      if (isRelaying) {
        waitForRelayedTx(taskId, [txId], safeAddress)
      }
    }
    // `provider` is updated when switching chains, re-running this effect
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider])
}

/** Of a transaction whose nonce is still free then, in ms. The wallet may have dropped or replaced it */
export const LOST_AFTER = 30 * 60_000

/** Of a function that every Safe has: nonce() */
const NONCE = '0xaffed0e0'

/**
 * Swarm has no receipts of new blocks. A transaction is done once the history has it. It never will be if another one
 * took its nonce, and it may be lost if none has for long
 */
const useSwarmTxMonitor = (historicalTxs: DetailedTransaction[]): void => {
  const { safe, safeAddress } = useSafeInfo()
  const { chainId, nonce: nextNonce } = safe
  const isSwarm = isSwarmChain(chainId)
  const pendingTxs = useAppSelector(selectPendingTxs)
  const addedTxs = useAppSelector((state) => selectAddedTxs(state, chainId, safeAddress), isEqual)
  const provider = useWeb3ReadOnly()
  const { state: history } = useSwarmHistoryState()
  const status = useSwarmStatus()
  // Of a page in the background the state stands still
  const base = status?.state === 'ready' && !status.base.snapshotReason ? status.base : undefined

  useEffect(() => {
    if (!isSwarm || !base) return
    let isCurrent = true
    for (const [key, tx] of Object.entries(addedTxs ?? {})) {
      const txId = buildMultisigTxId(safeAddress, key)
      const { sentAt } = pendingTxs[txId] ?? {}
      if (!sentAt) continue

      const { nonce } = tx.data
      const other = historicalTxs.find(({ transaction: { id, executionInfo } }) => {
        return isMultisigExecutionInfo(executionInfo) && executionInfo.nonce === nonce && normalizeTxId(id) !== txId
      })
      // Not being listed proves nothing, as the history ends before the block of the state and can have gaps
      const own = history?.items.find((item) => item.kind === 'execution' && item.safeTxHash === key)
      const fail = (reason: string) => txDispatch(TxEvent.FAILED, { txId, error: new Error(reason) })

      if (own?.kind === 'execution') {
        if (!own.isSuccess) fail('It was executed, but what it does failed.')
      } else if (other) {
        fail(`Another transaction with nonce ${nonce} was executed instead.`)
      } else if (nonce >= nextNonce && base.timestamp * 1000 > sentAt + LOST_AFTER) {
        // The Safe that is shown is read again only after the block is known
        const isFree = async () => BigNumber.from(await provider?.call({ to: safeAddress, data: NONCE })).lte(nonce)
        isFree().then(
          (free) =>
            free &&
            isCurrent &&
            fail('Not executed within 30 minutes. Look in your wallet whether it is still waiting there.'),
          () => {},
        )
      }
    }
    return () => {
      isCurrent = false
    }
  }, [isSwarm, base, pendingTxs, addedTxs, historicalTxs, history, nextNonce, safeAddress, provider])
}

const useTxPendingStatuses = (): void => {
  const dispatch = useAppDispatch()
  const { safe, safeAddress } = useSafeInfo()
  const { chainId } = safe
  const txHistory = useTxHistory()
  const historicalTxs = useMemo(() => {
    return txHistory.data?.filter(isTransactionListItem) || []
  }, [txHistory.data])

  useTxMonitor()

  // Subscribe to pending statuses
  useEffect(() => {
    const unsubFns = Object.entries(pendingStatuses).map(([event, status]) =>
      txSubscribe(event as TxEvent, (detail) => {
        // All pending txns should have a txId
        const txId = 'txId' in detail && detail.txId
        if (!txId) return

        // Clear the pending status if the tx is no longer pending
        const isFinished = status === null
        if (isFinished) {
          dispatch(clearPendingTx({ txId }))
          return
        }

        // If we have future issues with statuses, we should refactor `useTxPendingStatuses`
        // @see https://github.com/safe-global/safe-wallet-web/issues/1754
        const isIndexed = historicalTxs.some((tx) => tx.transaction.id === txId)

        if (!isIndexed) {
          // Or set a new status
          dispatch(
            setPendingTx({
              chainId,
              safeAddress: 'safeAddress' in detail ? detail.safeAddress : safeAddress,
              txId,
              status,
              txHash: 'txHash' in detail ? detail.txHash : undefined,
              groupKey: 'groupKey' in detail ? detail.groupKey : undefined,
              signerAddress: `signerAddress` in detail ? detail.signerAddress : undefined,
              taskId: 'taskId' in detail ? detail.taskId : undefined,
              ...(isSwarmChain(chainId) && event === TxEvent.PROCESSING && { sentAt: Date.now() }),
            }),
          )
        }
      }),
    )

    return () => {
      unsubFns.forEach((unsub) => unsub())
    }
  }, [dispatch, chainId, safeAddress, historicalTxs])

  // After the subscription, which has to hear of what it finds at once
  useSwarmTxMonitor(historicalTxs)
}

export default useTxPendingStatuses
