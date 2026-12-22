import {
  _TypedDataEncoder,
  arrayify,
  getAddress,
  hashMessage,
  hexDataLength,
  hexDataSlice,
  id,
  recoverAddress,
} from 'ethers/lib/utils'
import type { SafeTransactionData } from '@safe-global/safe-core-sdk-types'
import semverSatisfies from 'semver/functions/satisfies'
import { Safe__factory } from '@/types/contracts/factories/@safe-global/safe-deployments/dist/assets/v1.4.1'

/** Same topic in every version: `txHash` became indexed in 1.4.1, which does not change the signature. */
export const EXECUTION_SUCCESS = id('ExecutionSuccess(bytes32,uint256)')
export const EXECUTION_FAILURE = id('ExecutionFailure(bytes32,uint256)')
/** ETH that was sent to the Safe, logged since version 1.3.0 */
export const SAFE_RECEIVED = id('SafeReceived(address,uint256)')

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

/** `execTransaction(...)`: the same in every version of the Safe */
const safeInterface = Safe__factory.createInterface()
const EXEC_TRANSACTION = safeInterface.getSighash('execTransaction')

export type SafeCall = { tx: Omit<SafeTransactionData, 'nonce'>; signatures: string }

/**
 * Every call of `execTransaction` in a transaction's data: the data itself, or anywhere inside it when another
 * contract calls the Safe, such as another Safe that owns it, or a batch. Whether one is the call that was
 * executed is for the hash to prove.
 */
export const findSafeCalls = (input: string): SafeCall[] => {
  const calls: SafeCall[] = []
  const selector = EXEC_TRANSACTION.slice(2)
  for (let at = input.indexOf(selector, 2); at >= 0; at = input.indexOf(selector, at + 2)) {
    if (at % 2 !== 0) continue
    try {
      const args = safeInterface.decodeFunctionData('execTransaction', `0x${input.slice(at)}`)
      const [to, value, data, operation, safeTxGas, baseGas, gasPrice, gasToken, refundReceiver, signatures] = args
      const numbers = {
        value: value.toString(),
        safeTxGas: safeTxGas.toString(),
        baseGas: baseGas.toString(),
        gasPrice: gasPrice.toString(),
      }
      calls.push({ tx: { to, data, operation, gasToken, refundReceiver, ...numbers }, signatures })
    } catch {
      // The same four bytes as something else
    }
  }
  return calls
}

const SIGNATURE_BYTES = 65

/** `signature` is undefined where the owner did not sign but approved the hash, or is a contract */
export type Confirmation = { signer: string; signature?: string }

/**
 * Who confirmed an executed transaction, from the signatures that the Safe accepted. They are sorted by signer, and
 * the data of contract signatures follows them, which is where the order ends.
 */
export const getConfirmations = (safeTxHash: string, signatures: string): Confirmation[] => {
  const confirmations: Confirmation[] = []
  for (let at = 0; at + SIGNATURE_BYTES <= hexDataLength(signatures); at += SIGNATURE_BYTES) {
    const signature = hexDataSlice(signatures, at, at + SIGNATURE_BYTES)
    const v = parseInt(signature.slice(-2), 16)
    let signer: string
    try {
      if (v <= 1) {
        // A contract, or an owner who approved the hash before or executes the transaction: named in place of `r`
        signer = getAddress(hexDataSlice(signature, 12, 32))
      } else if (v > 30) {
        const signed = hashMessage(arrayify(safeTxHash))
        signer = recoverAddress(signed, signature.slice(0, -2) + (v - 4).toString(16))
      } else {
        signer = recoverAddress(safeTxHash, signature)
      }
    } catch {
      break
    }
    const last = confirmations[confirmations.length - 1]
    if (last && signer.toLowerCase() <= last.signer.toLowerCase()) break
    confirmations.push({ signer, ...(v > 1 && { signature }) })
  }
  return confirmations
}
