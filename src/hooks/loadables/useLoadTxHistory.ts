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
import type { Log } from '@ethersproject/providers'
import { buildMultisigTxId } from '@/utils/tx-id'
import { isSwarmChain } from '@/services/ethswarm'
import {
  EXECUTION_SUCCESS,
  findLaterNonce,
  findNonce,
  getNewestExecutionLogs,
  MAX_RECEIVED,
} from '@/services/ethswarm/history'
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

/** Executions whose transaction is looked at to find the first listed nonce: one may not call the Safe directly */
const FIRST_NONCE_TRIES = 3

/** By the hash of the execution, as the search takes a while and the history is read again on every poll */
const laterNonces = new Map<string, number | undefined>()

/**
 * The history that is on Swarm starts at some block rather than at the Safe's creation, and it goes on after the
 * state block. So the nonces are counted from the Safe's nonce at the state block, back and forth, over failed
 * executions too, and each is checked against its hash.
 */
export const getSwarmTxHistory = async (
  provider: SwarmProvider,
  safeAddress: string,
  version: string | null,
): Promise<TxHistory | undefined> => {
  const safeContract = getSafeContract(safeAddress, version, provider)
  if (!safeContract || !version) return

  const { firstBlock, lastBlock, block } = provider.base
  const [{ logs, received, fromBlock }, nonce] = await Promise.all([
    getNewestExecutionLogs(provider, safeAddress, firstBlock, lastBlock),
    safeContract.nonce().then((value: BigNumber) => value.toNumber()) as Promise<number>,
  ])
  const safe = { address: safeAddress, version, chainId: provider.network.chainId.toString() }
  const getTimestamp = async (blockNumber: number) => (await provider.getBlock(blockNumber)).timestamp
  const getSafeTxHash = (log: Log): string => safeContract.interface.parseLog(log).args.txHash

  /** Undefined when it is not a direct call of `execTransaction` */
  const getSafeTx = async (log: Log) => {
    const { data, from } = await provider.getTransaction(log.transactionHash)
    try {
      return { from, tx: parseDecodedTxData(safeContract.interface.decodeFunctionData('execTransaction', data), 0) }
    } catch {
      return { from }
    }
  }

  const getFirstNonce = async (): Promise<number | undefined> => {
    if (fromBlock <= block + 1) return nonce - logs.filter((log) => log.blockNumber <= block).length

    // A busy Safe's newest executions can all be after the state block, with others in between
    for (const [i, log] of logs.slice(0, FIRST_NONCE_TRIES).entries()) {
      const safeTxHash = getSafeTxHash(log)
      if (!laterNonces.has(safeTxHash)) {
        const { tx } = await getSafeTx(log)
        laterNonces.set(safeTxHash, tx && findLaterNonce(safe, tx, safeTxHash, nonce + i))
      }
      const found = laterNonces.get(safeTxHash)
      if (found !== undefined) return found - i
    }
  }

  const firstNonce = await getFirstNonce()
  setHistoryRange({
    safeAddress,
    block: fromBlock,
    timestamp: await getTimestamp(fromBlock),
    olderCount: firstNonce === undefined ? undefined : Math.max(0, firstNonce),
    newerCount: firstNonce === undefined ? logs.length : Math.max(0, firstNonce + logs.length - nonce),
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

  const items = await Promise.all(
    logs.map(async (log, i): Promise<TxHistoryItem | undefined> => {
      if (log.topics[0] !== EXECUTION_SUCCESS) return

      const safeTxHash = getSafeTxHash(log)
      const [timestamp, { from, tx }] = await Promise.all([getTimestamp(log.blockNumber), getSafeTx(log)])
      const found = tx && firstNonce !== undefined ? findNonce(safe, tx, safeTxHash, firstNonce + i) : undefined

      return {
        txId: buildMultisigTxId(safeAddress, safeTxHash),
        txHash: log.transactionHash,
        safeTxHash,
        timestamp: timestamp * 1000,
        executor: from,
        decodedTxData: tx && found !== undefined ? { ...tx, nonce: found } : undefined,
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
