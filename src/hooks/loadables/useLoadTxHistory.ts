import { useEffect, useMemo, useRef } from 'react'
import useAsync, { type AsyncResult } from '../useAsync'
import { Errors, logError } from '@/services/exceptions'
import useSafeInfo from '../useSafeInfo'
import useIntervalCounter from '@/hooks/useIntervalCounter'
import { POLLING_INTERVAL } from '@/config/constants'
import { useMultiWeb3ReadOnly } from '@/hooks/wallets/web3'
import { useAppDispatch } from '@/store'
import { showNotification } from '@/store/notificationsSlice'
import { getSafeContract } from '@/utils/safe-versions'
import type { SafeTransactionData } from '@safe-global/safe-core-sdk-types'
import type { Result } from 'ethers/lib/utils'
import { buildMultisigTxId } from '@/utils/tx-id'
import { isSwarmChain } from '@/services/ethswarm'
import type { HistoryState } from '@/services/ethswarm/historyLoader'
import { useSwarmHistoryState } from '@/hooks/useSwarmHistory'
import { useSentTransactions } from '@/hooks/useSwarmHead'
import { setHistoryRange } from '@/services/ethswarm/status'

export type TxHistoryItem = {
  txId: string
  txHash: string
  safeTxHash: string
  timestamp: number
  executor: string
  decodedTxData?: SafeTransactionData
  /** The chain can still drop it, so it counts as pending for as long. An RPC does not say */
  isFinal?: boolean
}

export type TxHistory = {
  [txId: string]: TxHistoryItem
}

function parseDecodedTxData(decodedTxData: Result, nonce: number): SafeTransactionData {
  const [to, value, data, operation, safeTxGas, baseGas, gasPrice, gasToken, refundReceiver] = decodedTxData
  return {
    to,
    value,
    data,
    operation,
    safeTxGas,
    baseGas,
    gasPrice,
    gasToken,
    refundReceiver,
    nonce,
  }
}

/** What is loaded of the history from Swarm, for the parts of the app that only ask what was executed */
export const toTxHistory = (
  safeAddress: string,
  { items, finalBlock }: Pick<HistoryState, 'items'> & { finalBlock: number },
): TxHistory => {
  const history: TxHistory = {}
  for (const item of items) {
    // A failed execution must not count as a success of the queued transaction
    if (item.kind !== 'execution' || !item.isSuccess) continue
    const txId = buildMultisigTxId(safeAddress, item.safeTxHash)
    history[txId] = {
      txId,
      txHash: item.txHash,
      safeTxHash: item.safeTxHash,
      timestamp: item.timestamp * 1000,
      executor: item.sender,
      decodedTxData: item.call?.safeTx,
      isFinal: item.block <= finalBlock,
    }
  }
  return history
}

/** The same failure can come with the time of its block or without */
const withoutTimes = (error?: Error) => error?.message.replace(/ \([^)]*\)/g, '')

/** Loads the first page of the history from Swarm. The history page asks for more */
const useSwarmTxHistory = (): AsyncResult<TxHistory> => {
  const { safeAddress, loader, state } = useSwarmHistoryState()

  useEffect(() => {
    loader?.loadFirst()
  }, [loader])
  useSentTransactions()

  // The queue needs all that was executed since the state block, on every page of the app, and only the history page has
  // a button to go on. What does not verify will not the next time either
  const hasStarted = state?.fromBlock !== undefined || !!state?.error
  const goesOn = hasStarted && !state.isLoading && state.hasMore && state.error?.name !== 'VerifyError'
  useEffect(() => {
    if (!loader || !goesOn || loader.knowsUsedNonces()) return
    const timer = setTimeout(loader.loadMore, POLLING_INTERVAL)
    return () => clearTimeout(timer)
  }, [loader, goesOn])

  // The same failure again is no news
  const last = useRef<{ loader: typeof loader; error?: Error }>({ loader })
  if (last.current.loader !== loader) last.current = { loader }
  if (state?.error ? withoutTimes(state.error) !== withoutTimes(last.current.error) : !state?.isLoading) {
    last.current.error = state?.error
  }

  useEffect(() => {
    if (state?.fromBlock === undefined) return
    const { head } = state
    // An index of the newest blocks leaves some out
    const isNewer = !!head?.isComplete && head.by === 'blocks' && !head.unread && head.block > (state.upTo?.block ?? 0)
    const upTo = isNewer
      ? { block: head.block, timestamp: head.timestamp, isFinal: head.block <= head.finalBlock }
      : state.upTo
    setHistoryRange({ safeAddress, block: state.fromBlock, timestamp: state.fromTime, upTo })
  }, [safeAddress, state])

  const isRead = !!state && (state.items.length > 0 || state.fromBlock !== undefined)
  const items = state?.items
  // The index only has final ones
  const finalBlock = Math.max(state?.head?.finalBlock ?? 0, state?.upTo?.block ?? 0)
  const data = useMemo(
    () => (isRead && items ? toTxHistory(safeAddress, { items, finalBlock }) : undefined),
    [isRead, items, safeAddress, finalBlock],
  )
  return [data, last.current.error, !!state?.isLoading]
}

export const useLoadTxHistory = (): AsyncResult<TxHistory> => {
  const dispatch = useAppDispatch()
  const provider = useMultiWeb3ReadOnly()
  const { safe, safeAddress } = useSafeInfo()
  const { chainId } = safe
  const isSwarm = isSwarmChain(chainId)
  const swarmHistory = useSwarmTxHistory()
  const [pollCount, resetPolling] = useIntervalCounter(POLLING_INTERVAL)

  const rpcHistory = useAsync<TxHistory | undefined>(
    async () => {
      if (!safeAddress || !provider || isSwarm) return

      const safeContract = getSafeContract(safeAddress, safe.version, provider)

      if (!safeContract) return

      const logs = await safeContract.queryFilter(safeContract.filters.ExecutionSuccess(), 0, 'latest')

      let txs = await Promise.all(
        logs.map(async (log, i) => {
          const [timestamp, { executor, decodedTxData }]: [
            number,
            { executor: string; decodedTxData: Result | undefined },
          ] = await Promise.all([
            provider.getBlock(log.blockNumber).then((block) => block.timestamp * 1000),
            provider.getTransaction(log.transactionHash).then((tx) => {
              try {
                const decodedTxData = safeContract.interface.decodeFunctionData('execTransaction', tx.data)
                return { executor: tx.from, decodedTxData }
              } catch (e) {
                return { executor: tx.from, decodedTxData: undefined }
              }
            }),
          ])

          return {
            txId: buildMultisigTxId(safeAddress, log.args.txHash),
            txHash: log.transactionHash,
            safeTxHash: log.args.txHash,
            timestamp,
            executor,
            decodedTxData: decodedTxData ? parseDecodedTxData(decodedTxData, i) : undefined,
          }
        }),
      )

      return txs.reduce((acc, tx) => {
        acc[tx.txId] = tx
        return acc
      }, {} as TxHistory)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [safeAddress, provider, pollCount, isSwarm],
    false,
  )
  const [data, error, loading] = isSwarm ? swarmHistory : rpcHistory

  // Log errors
  useEffect(() => {
    if (!error) return
    dispatch(
      showNotification({
        message: isSwarm
          ? 'Error fetching the transaction history from Swarm. If you see this error often, please consider using another Swarm node.'
          : 'Error fetching transaction history. If you see this error often, please consider using a more stable RPC URL.',
        groupKey: 'fetch-tx-history-error',
        variant: 'error',
        detailedMessage: error.message,
      }),
    )
    logError(Errors._602, error.message)
  }, [error, dispatch, isSwarm])

  // Reset the counter when safe address/chainId changes
  useEffect(() => {
    resetPolling()
  }, [resetPolling, safeAddress, chainId])

  return [data, error, loading]
}

export default useLoadTxHistory
