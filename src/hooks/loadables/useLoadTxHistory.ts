import { useEffect } from 'react'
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
import { BigNumber } from 'ethers'
import { getAddress, hexDataSlice, type Result } from 'ethers/lib/utils'
import { buildMultisigTxId } from '@/utils/tx-id'
import { isSwarmChain } from '@/services/ethswarm'
import { EXECUTION_SUCCESS, findNonce, getNewestExecutionLogs, MAX_RECEIVED } from '@/services/ethswarm/history'
import { SwarmProvider } from '@/services/ethswarm/provider'
import { setHistoryRange } from '@/services/ethswarm/status'

export type TxHistoryItem = {
  txId: string
  txHash: string
  safeTxHash: string
  timestamp: number
  executor: string
  decodedTxData?: SafeTransactionData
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

/**
 * The history that is on Swarm starts at some block rather than at the Safe's creation. So the nonces are counted
 * back from the Safe's nonce at the state block, over failed executions too, and each is checked against its hash.
 */
export const getSwarmTxHistory = async (
  provider: SwarmProvider,
  safeAddress: string,
  version: string | null,
): Promise<TxHistory | undefined> => {
  const safeContract = getSafeContract(safeAddress, version, provider)
  if (!safeContract || !version) return

  const { firstBlock, block } = provider.base
  const [{ logs, received, fromBlock }, nonce] = await Promise.all([
    getNewestExecutionLogs(provider, safeAddress, firstBlock, block),
    safeContract.nonce(),
  ])
  const getTimestamp = async (blockNumber: number) => (await provider.getBlock(blockNumber)).timestamp
  setHistoryRange({
    safeAddress,
    block: fromBlock,
    timestamp: await getTimestamp(fromBlock),
    olderCount: Math.max(0, nonce.toNumber() - logs.length),
    received: await Promise.all(
      received
        .slice(-MAX_RECEIVED)
        .reverse()
        .map(async (log) => ({
          id: `${log.transactionHash}-${log.logIndex}`,
          txHash: log.transactionHash,
          from: getAddress(hexDataSlice(log.topics[1], 12)),
          value: BigNumber.from(log.data).toString(),
          timestamp: await getTimestamp(log.blockNumber),
        })),
    ),
  })
  const safe = { address: safeAddress, version, chainId: provider.network.chainId.toString() }

  const items = await Promise.all(
    logs.map(async (log, i): Promise<TxHistoryItem | undefined> => {
      if (log.topics[0] !== EXECUTION_SUCCESS) return

      const safeTxHash: string = safeContract.interface.parseLog(log).args.txHash
      const [{ timestamp }, tx] = await Promise.all([
        provider.getBlock(log.blockNumber),
        provider.getTransaction(log.transactionHash),
      ])

      let decodedTxData: SafeTransactionData | undefined
      try {
        const args = safeContract.interface.decodeFunctionData('execTransaction', tx.data)
        const expected = nonce.toNumber() - logs.length + i
        const data = parseDecodedTxData(args, expected)
        const found = findNonce(safe, data, safeTxHash, expected)
        decodedTxData = found === undefined ? undefined : { ...data, nonce: found }
      } catch {
        // Not a direct call of `execTransaction`
      }

      return {
        txId: buildMultisigTxId(safeAddress, safeTxHash),
        txHash: log.transactionHash,
        safeTxHash,
        timestamp: timestamp * 1000,
        executor: tx.from,
        decodedTxData,
      }
    }),
  )

  return items.reduce<TxHistory>((acc, item) => {
    if (item) acc[item.txId] = item
    return acc
  }, {})
}

export const useLoadTxHistory = (): AsyncResult<TxHistory> => {
  const dispatch = useAppDispatch()
  const provider = useMultiWeb3ReadOnly()
  const { safe, safeAddress } = useSafeInfo()
  const { chainId } = safe
  const [pollCount, resetPolling] = useIntervalCounter(POLLING_INTERVAL)

  const [data, error, loading] = useAsync<TxHistory | undefined>(
    async () => {
      if (!safeAddress || !provider) return

      const readOnlyProvider: unknown = provider
      if (readOnlyProvider instanceof SwarmProvider) {
        return getSwarmTxHistory(readOnlyProvider, safeAddress, safe.version)
      }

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
    [safeAddress, provider, pollCount],
    false,
  )

  // Log errors
  useEffect(() => {
    if (!error) return
    dispatch(
      showNotification({
        message: isSwarmChain(chainId)
          ? 'Error fetching the transaction history from Swarm. If you see this error often, please consider using another Swarm node.'
          : 'Error fetching transaction history. If you see this error often, please consider using a more stable RPC URL.',
        groupKey: 'fetch-tx-history-error',
        variant: 'error',
        detailedMessage: error.message,
      }),
    )
    logError(Errors._602, error.message)
  }, [error, dispatch, chainId])

  // Reset the counter when safe address/chainId changes
  useEffect(() => {
    resetPolling()
  }, [resetPolling, safeAddress, chainId])

  return [data, error, loading]
}

export default useLoadTxHistory
