import { _TypedDataEncoder, id } from 'ethers/lib/utils'
import type { Log, Provider } from '@ethersproject/providers'
import type { SafeTransactionData } from '@safe-global/safe-core-sdk-types'
import semverSatisfies from 'semver/functions/satisfies'
import { OVER_LIMIT } from './reader'

/** Same topic in every version: `txHash` became indexed in 1.4.1, which does not change the signature. */
export const EXECUTION_SUCCESS = id('ExecutionSuccess(bytes32,uint256)')
export const EXECUTION_FAILURE = id('ExecutionFailure(bytes32,uint256)')
/** ETH that was sent to the Safe, logged since version 1.3.0 */
export const SAFE_RECEIVED = id('SafeReceived(address,uint256)')

/** Each execution takes about half a second to read and verify, and a busy Safe has hundreds a day */
const ENOUGH_EXECUTIONS = 50
/** Listed at most, as anyone can send any number of them */
export const MAX_RECEIVED = 50
const FIRST_WINDOW = 64

/**
 * The logs of a Safe's newest executions and of the ETH it received since, oldest first, and the block they start at:
 * later than `firstBlock` where there are more than enough. Failed executions too, as they use up a nonce. The blocks
 * are searched backwards in growing windows, and in half of one that has more logs than one request may read.
 */
export const getNewestExecutionLogs = async (
  provider: Provider,
  address: string,
  firstBlock: number,
  lastBlock: number,
): Promise<{ logs: Log[]; received: Log[]; fromBlock: number }> => {
  const topics = [[EXECUTION_SUCCESS, EXECUTION_FAILURE, SAFE_RECEIVED]]
  let logs: Log[] = []
  let received: Log[] = []
  let start = lastBlock + 1
  let size = FIRST_WINDOW

  while (start > firstBlock && logs.length < ENOUGH_EXECUTIONS) {
    const toBlock = start - 1
    const fromBlock = Math.max(firstBlock, start - size)
    try {
      const found = await provider.getLogs({ address, fromBlock, toBlock, topics })
      logs = found.filter((log) => log.topics[0] !== SAFE_RECEIVED).concat(logs)
      received = found.filter((log) => log.topics[0] === SAFE_RECEIVED).concat(received)
      start = fromBlock
      size *= 2
    } catch (e) {
      if ((e as { code?: unknown }).code !== OVER_LIMIT || fromBlock >= toBlock) throw e
      size = Math.ceil((toBlock - fromBlock + 1) / 2)
    }
  }

  if (logs.length <= ENOUGH_EXECUTIONS) return { logs, received, fromBlock: start }

  // A window can hold far more than enough. The oldest block that is kept is kept whole
  const fromBlock = logs[logs.length - ENOUGH_EXECUTIONS].blockNumber
  const isKept = (log: Log) => log.blockNumber >= fromBlock
  return { logs: logs.filter(isKept), received: received.filter(isKept), fromBlock }
}

const SAFE_TX_TYPES = {
  SafeTx: [
    { type: 'address', name: 'to' },
    { type: 'uint256', name: 'value' },
    { type: 'bytes', name: 'data' },
    { type: 'uint8', name: 'operation' },
    { type: 'uint256', name: 'safeTxGas' },
    { type: 'uint256', name: 'baseGas' },
    { type: 'uint256', name: 'gasPrice' },
    { type: 'address', name: 'gasToken' },
    { type: 'address', name: 'refundReceiver' },
    { type: 'uint256', name: 'nonce' },
  ],
}

type HashedSafe = { address: string; version: string; chainId: string }

export const hashSafeTx = (safe: HashedSafe, tx: SafeTransactionData): string => {
  // The chain id is part of the domain since 1.3.0
  const hasChainId = semverSatisfies(safe.version.split('+')[0], '>=1.3.0')
  const domain = { verifyingContract: safe.address, ...(hasChainId && { chainId: safe.chainId }) }
  return _TypedDataEncoder.hash(domain, SAFE_TX_TYPES, tx)
}

/** How far the nonce may be from its expected place: executions can nest, and the log index can miss one */
const NONCE_SEARCH = 50

/**
 * The nonce a transaction was executed with, proved by its hash, or undefined if the data does not belong to
 * the hash (when the Safe was called by another contract, or `tx` is the transaction of an outer Safe).
 */
export const findNonce = (
  safe: HashedSafe,
  tx: Omit<SafeTransactionData, 'nonce'>,
  safeTxHash: string,
  expected: number,
): number | undefined => {
  const isNonce = (nonce: number) => nonce >= 0 && hashSafeTx(safe, { ...tx, nonce }) === safeTxHash

  if (isNonce(expected)) return expected
  for (let distance = 1; distance <= NONCE_SEARCH; distance++) {
    if (isNonce(expected - distance)) return expected - distance
    if (isNonce(expected + distance)) return expected + distance
  }
}

/** Far more executions than the busiest Safes have between the state block and the listed ones */
const FIRST_NONCE_SEARCH = 10_000

/**
 * The nonce of an execution that is some unknown number of executions after nonce `from`, proved by its hash.
 * `findNonce` looks around an expected nonce instead.
 */
export const findLaterNonce = (
  safe: HashedSafe,
  tx: Omit<SafeTransactionData, 'nonce'>,
  safeTxHash: string,
  from: number,
): number | undefined => {
  for (let nonce = from; nonce < from + FIRST_NONCE_SEARCH; nonce++) {
    if (hashSafeTx(safe, { ...tx, nonce }) === safeTxHash) return nonce
  }
}
