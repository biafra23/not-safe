import type { DataDecoded, InternalTransaction, Parameter } from '@safe-global/safe-gateway-typescript-sdk'
import { BigNumber } from 'ethers'
import { getAddress, hexDataLength, hexDataSlice, Interface, type FunctionFragment } from 'ethers/lib/utils'
import {
  AllowanceModule__factory,
  Create_call__factory,
  Multi_send__factory,
  Safe_migration__factory,
  Sign_message_lib__factory,
} from '@/types/contracts'
import { Gnosis_safe__factory } from '@/types/contracts/factories/@safe-global/safe-deployments/dist/assets/v1.3.0'
import { Safe__factory } from '@/types/contracts/factories/@safe-global/safe-deployments/dist/assets/v1.4.1'
import { getFunctionSignature } from '@/utils/hash-lookup'

// In the order they are tried
const createInterfaces = () =>
  [
    new Interface([
      'function transfer(address to, uint256 value)',
      'function approve(address spender, uint256 value)',
      'function transferFrom(address from, address to, uint256 value)',
      'function increaseAllowance(address spender, uint256 addedValue)',
      'function decreaseAllowance(address spender, uint256 subtractedValue)',
      'function setApprovalForAll(address operator, bool approved)',
      'function safeTransferFrom(address from, address to, uint256 tokenId)',
      'function safeTransferFrom(address from, address to, uint256 tokenId, bytes data)',
      'function safeTransferFrom(address from, address to, uint256 id, uint256 value, bytes data)',
      'function safeBatchTransferFrom(address from, address to, uint256[] ids, uint256[] values, bytes data)',
      'function deposit()',
      'function withdraw(uint256 value)',
    ]),
    Safe__factory.createInterface(),
    Gnosis_safe__factory.createInterface(),
    // Safes older than 1.3.0, and newer than 1.4.1
    new Interface(['function changeMasterCopy(address masterCopy)', 'function setModuleGuard(address moduleGuard)']),
    Multi_send__factory.createInterface(),
    Sign_message_lib__factory.createInterface(),
    Create_call__factory.createInterface(),
    AllowanceModule__factory.createInterface(),
    Safe_migration__factory.createInterface(),
  ] as Interface[]

type KnownFunction = { iface: Interface; fragment: FunctionFragment }
let knownFunctions: Map<string, KnownFunction>

const getKnownFunction = (selector: string): KnownFunction | undefined => {
  if (!knownFunctions) {
    knownFunctions = new Map()
    for (const iface of createInterfaces()) {
      for (const fragment of Object.values(iface.functions)) {
        const key = iface.getSighash(fragment)
        if (!knownFunctions.has(key)) knownFunctions.set(key, { iface, fragment })
      }
    }
  }
  return knownFunctions.get(selector)
}

type ParamValue = Parameter['value']

const toParamValue = (value: unknown): ParamValue => {
  if (Array.isArray(value)) return value.map(toParamValue) as ParamValue
  return BigNumber.isBigNumber(value) ? value.toString() : String(value)
}

const decodeWith = (iface: Interface, fragment: FunctionFragment, data: string): DataDecoded | undefined => {
  try {
    const args = iface.decodeFunctionData(fragment, data)
    // Data that merely starts like this function: a decoder reads anything, and ignores what follows
    if (iface.encodeFunctionData(fragment, args as unknown[]).toLowerCase() !== data.toLowerCase()) return
    return {
      method: fragment.name,
      parameters: fragment.inputs.map((input, i) => ({
        name: input.name ?? `param${i}`,
        type: input.type,
        value: toParamValue(args[i]),
      })),
    }
  } catch {
    return
  }
}

const HEAD_BYTES = 85 // uint8 operation, address to, uint256 value, uint256 data length

/** The calls in the `transactions` parameter of `multiSend`, or undefined when it has not that form. */
export const splitMultiSend = (transactions: string): InternalTransaction[] | undefined => {
  const calls: InternalTransaction[] = []
  const end = hexDataLength(transactions)
  let at = 0
  while (at < end) {
    if (at + HEAD_BYTES > end) return
    const length = BigNumber.from(hexDataSlice(transactions, at + 53, at + HEAD_BYTES))
    const next = length.add(at + HEAD_BYTES)
    if (next.gt(end)) return
    calls.push({
      operation: parseInt(hexDataSlice(transactions, at, at + 1), 16),
      to: getAddress(hexDataSlice(transactions, at + 1, at + 21)),
      value: BigNumber.from(hexDataSlice(transactions, at + 21, at + 53)).toString(),
      data: hexDataSlice(transactions, at + HEAD_BYTES, next.toNumber()),
    })
    at = next.toNumber()
  }
  return calls
}

const MAX_DEPTH = 3

/**
 * The method and parameters of a contract call, or undefined for one that is not known. Only what is in this app is
 * used: the ABIs of the Safe contracts and of tokens, and else the copy of the 4byte signature database in
 * public/signatures, whose methods have no parameter names. No service is asked, and none learns which call is looked at.
 */
export const decodeCall = async (data: string, depth = 0): Promise<DataDecoded | undefined> => {
  if (hexDataLength(data) < 4) return
  const selector = hexDataSlice(data, 0, 4).toLowerCase()

  const known = getKnownFunction(selector)
  let decoded = known && decodeWith(known.iface, known.fragment, data)
  if (!decoded) {
    const signature = await getFunctionSignature(selector)
    if (!signature) return
    try {
      const iface = new Interface([`function ${signature}`])
      const [fragment] = Object.values(iface.functions)
      decoded = iface.getSighash(fragment) === selector ? decodeWith(iface, fragment, data) : undefined
    } catch {
      return
    }
  }

  const [parameter] = decoded?.parameters ?? []
  if (decoded?.method === 'multiSend' && parameter?.type === 'bytes' && depth < MAX_DEPTH) {
    const calls = splitMultiSend(parameter.value as string)
    if (calls) {
      parameter.valueDecoded = await Promise.all(
        calls.map(async (call) => ({ ...call, dataDecoded: await decodeCall(call.data ?? '0x', depth + 1) })),
      )
    }
  }
  return decoded
}
