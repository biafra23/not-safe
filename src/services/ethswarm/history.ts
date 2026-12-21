import { _TypedDataEncoder, id } from 'ethers/lib/utils'
import type { Log, Provider } from '@ethersproject/providers'
import type { SafeTransactionData } from '@safe-global/safe-core-sdk-types'
import semverSatisfies from 'semver/functions/satisfies'
import { OVER_LIMIT } from './reader'

/** Same topic in every version: `txHash` became indexed in 1.4.1, which does not change the signature. */
export const EXECUTION_SUCCESS = id('ExecutionSuccess(bytes32,uint256)')
export const EXECUTION_FAILURE = id('ExecutionFailure(bytes32,uint256)')

/**
 * The logs of a Safe's executions, successful or not, oldest first. Both kinds use up a nonce.
 * A range with more logs than one request may read is asked for in halves.
 */
export const getExecutionLogs = async (
  provider: Provider,
  address: string,
  fromBlock: number,
  toBlock: number,
): Promise<Log[]> => {
  try {
    return await provider.getLogs({ address, fromBlock, toBlock, topics: [[EXECUTION_SUCCESS, EXECUTION_FAILURE]] })
  } catch (e) {
    if ((e as { code?: unknown }).code !== OVER_LIMIT || fromBlock >= toBlock) throw e

    const middle = Math.floor((fromBlock + toBlock) / 2)
    const older = await getExecutionLogs(provider, address, fromBlock, middle)
    const newer = await getExecutionLogs(provider, address, middle + 1, toBlock)
    return older.concat(newer)
  }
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
