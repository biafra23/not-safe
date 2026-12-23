import {
  _TypedDataEncoder,
  arrayify,
  getAddress,
  hashMessage,
  hexDataLength,
  hexDataSlice,
  id,
  keccak256,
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

const getDomain = ({ version, address, chainId }: HashedSafe) => {
  // The chain id is part of the domain since 1.3.0
  const hasChainId = semverSatisfies(version.split('+')[0], '>=1.3.0')
  return { verifyingContract: address, ...(hasChainId && { chainId }) }
}

export const hashSafeTx = (safe: HashedSafe, tx: SafeTransactionData): string =>
  _TypedDataEncoder.hash(getDomain(safe), SAFE_TX_TYPES, tx)

/** `hashSafeTx` for many nonces: only the last word of what is hashed differs, so the rest is encoded once */
const createNonceHasher = (safe: HashedSafe, tx: Omit<SafeTransactionData, 'nonce'>) => {
  const struct = arrayify(_TypedDataEncoder.from(SAFE_TX_TYPES).encodeData('SafeTx', { ...tx, nonce: 0 }))
  const nonceWord = new DataView(struct.buffer, struct.byteOffset + struct.length - 32)
  const message = new Uint8Array(66)
  message.set([0x19, 0x01])
  message.set(arrayify(_TypedDataEncoder.hashDomain(getDomain(safe))), 2)

  return (nonce: number): string => {
    nonceWord.setUint32(24, Math.floor(nonce / 2 ** 32))
    nonceWord.setUint32(28, nonce % 2 ** 32)
    message.set(arrayify(keccak256(struct)), 34)
    return keccak256(message)
  }
}

/** How far the nonce may be from its expected place: executions can nest, and the log index can miss one */
export const NONCE_SEARCH = 50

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
  const hash = createNonceHasher(safe, tx)
  const isNonce = (nonce: number) => nonce >= 0 && hash(nonce) === safeTxHash

  if (isNonce(expected)) return expected
  for (let distance = 1; distance <= NONCE_SEARCH; distance++) {
    if (isNonce(expected - distance)) return expected - distance
    if (isNonce(expected + distance)) return expected + distance
  }
}

/** Far more executions than the busiest Safes have between the state block and the listed ones */
export const FIRST_NONCE_SEARCH = 10_000

/**
 * The nonce of an execution that is some unknown number of executions after nonce `from`, proved by its hash.
 * `findNonce` looks around an expected nonce instead.
 */
export const findLaterNonce = (
  safe: HashedSafe,
  tx: Omit<SafeTransactionData, 'nonce'>,
  safeTxHash: string,
  from: number,
  count = FIRST_NONCE_SEARCH,
): number | undefined => {
  const hash = createNonceHasher(safe, tx)
  for (let nonce = from; nonce < from + count; nonce++) {
    if (hash(nonce) === safeTxHash) return nonce
  }
}

/** The selector of `execTransaction(...)`: the same in every version of the Safe */
const EXEC_TRANSACTION = '6a761202'
let safeInterface: ReturnType<typeof Safe__factory.createInterface>

export type SafeCall = {
  tx: Omit<SafeTransactionData, 'nonce'>
  signatures: string
  /** It is the transaction's data itself, and not somewhere inside it */
  isWhole: boolean
}

/**
 * Every call of `execTransaction` in a transaction's data: the data itself, or anywhere inside it when another
 * contract calls the Safe, such as another Safe that owns it, or a batch. Whether one is the call that was
 * executed is for the hash to prove.
 */
export const findSafeCalls = (input: string): SafeCall[] => {
  const calls: SafeCall[] = []
  for (let at = input.indexOf(EXEC_TRANSACTION, 2); at >= 0; at = input.indexOf(EXEC_TRANSACTION, at + 2)) {
    if (at % 2 !== 0) continue
    try {
      safeInterface ??= Safe__factory.createInterface()
      const args = safeInterface.decodeFunctionData('execTransaction', `0x${input.slice(at)}`)
      const [to, value, data, operation, safeTxGas, baseGas, gasPrice, gasToken, refundReceiver, signatures] = args
      const numbers = {
        value: value.toString(),
        safeTxGas: safeTxGas.toString(),
        baseGas: baseGas.toString(),
        gasPrice: gasPrice.toString(),
      }
      calls.push({ tx: { to, data, operation, gasToken, refundReceiver, ...numbers }, signatures, isWhole: at === 2 })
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
 * Who confirmed an executed transaction, from the signatures that the Safe got. Only those of a direct call to the Safe
 * are known to be that: the hash of the transaction does not cover them. They are sorted by signer. The data of contract
 * signatures follows them, and each of those names the place of its own. The Safe checked the first ones, as many as
 * its threshold was: whoever executed the transaction can have added others.
 */
export const getConfirmations = (safeTxHash: string, signatures: string): Confirmation[] => {
  const confirmations: Confirmation[] = []
  let end = hexDataLength(signatures)
  for (let at = 0; at + SIGNATURE_BYTES <= end; at += SIGNATURE_BYTES) {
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
    if (v === 0) end = Math.min(end, parseInt(hexDataSlice(signature, 32, 64), 16))
    confirmations.push({ signer, ...(v > 1 && { signature }) })
  }
  return confirmations
}
