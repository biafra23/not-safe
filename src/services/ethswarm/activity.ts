import { defaultAbiCoder, getAddress, hexDataLength, hexDataSlice, id } from 'ethers/lib/utils'
import { BigNumber, constants } from 'ethers'
import sortBy from 'lodash/sortBy'
import chains from '@/config/chains'
import { getSpendingLimitModuleAddress } from '@/services/contracts/spendingLimitContracts'
import type { SwarmTransaction } from './client'
import { EXECUTION_FAILURE, EXECUTION_SUCCESS, SAFE_RECEIVED } from './history'
import { parseTransfers, type Transfer } from './transfers'

/** The roles of an address in a transaction, as bits, that eth2swarm's address index names */
export const ROLE = { TO: 0x02, EMITTER: 0x04, TOPIC: 0x08, TRACE: 0x20 }

const MODULE_SUCCESS = id('ExecutionFromModuleSuccess(address)')
const MODULE_FAILURE = id('ExecutionFromModuleFailure(address)')
/** Logged by the Safes made for L2s only, before they run it */
const MODULE_CALL = id('SafeModuleTransaction(address,address,uint256,bytes,uint8)')

/** The module of the spending limits logs each payment, right after the Safe made it. ETH has the zero address */
const ALLOWANCE_MODULE = getSpendingLimitModuleAddress(chains.eth)?.toLowerCase()
const ALLOWANCE_EVENTS: Record<string, string[] | undefined> = {
  // delegate, token, to, value, nonce
  [id('ExecuteAllowanceTransfer(address,address,address,address,uint96,uint16)')]: [
    ...['address', 'address', 'address', 'uint96', 'uint16'],
  ],
  // To whoever sends it to the chain: delegate, token, to, value
  [id('PayAllowanceTransfer(address,address,address,address,uint96)')]: ['address', 'address', 'address', 'uint96'],
}

/** How many words follow the first argument */
const SAFE_EVENTS: Record<string, number | undefined> = {
  [SAFE_RECEIVED]: 1,
  [EXECUTION_SUCCESS]: 1,
  [EXECUTION_FAILURE]: 1,
  [MODULE_SUCCESS]: 0,
  [MODULE_FAILURE]: 0,
}

/** What a module had the Safe do. `operation`: 1 is DELEGATECALL */
export type ModuleCall = { to: string; value: string; data: string; operation: number }

export type Activity = {
  /** Unique: the transaction and the log it is from */
  id: string
  txHash: string
  block: number
  /** In seconds */
  timestamp: number
  /** The account that sent the transaction */
  sender: string
  transfers: Transfer[]
} /** `isDirect`: the transaction called the Safe itself, and not another contract that called it */ & (
  | { kind: 'execution'; safeTxHash: string; isSuccess: boolean; input: string; isDirect: boolean }
  /**
   * `moduleCall` where the Safe logged it, `delegate` of whom a spending limit is that was used. Without either nothing
   * proves whether ETH was sent
   */
  | { kind: 'module'; module: string; isSuccess: boolean; moduleCall?: ModuleCall; delegate?: string }
  /** Sent to the Safe, or taken from it by someone it allowed to */
  | { kind: 'transfer' }
)

const decode = (types: string[], data: string) => {
  try {
    // A value that has not the form of its type throws only once it is read, so all of them are read here
    return [...defaultAbiCoder.decode(types, data)]
  } catch {}
}

const topicAddress = (topic: string) => getAddress(hexDataSlice(topic, 12))

/** Whether an event of a Safe has its first argument, a word, as a topic or in the data, and then `words` more */
const hasForm = ({ topics, data }: { topics: string[]; data: string }, words: number) =>
  topics.length <= 2 && hexDataLength(data) >= 32 * (words + (topics.length === 2 ? 0 : 1))

/**
 * What a verified transaction did to a Safe, newest first. The Safe logs an execution after all that happened in it,
 * so the transfers before that log, and after the previous such log, belong to it. The same goes for the call of a
 * module, but where the Safe also logs its start, only what was moved since then belongs to it, and to a failed one
 * nothing does.
 *
 * Code that runs as the Safe can log anything in its name. `onUnreadable` is called for each event that has the name of
 * one of the Safe's own, but not its form.
 */
export const readActivity = (
  safeAddress: string,
  { tx, header }: SwarmTransaction,
  onUnreadable: () => void = () => {},
): Activity[] => {
  // Whatever failed as a whole did nothing
  if (tx.status === 0) return []

  const isSafe = (address: string | null) => address?.toLowerCase() === safeAddress.toLowerCase()
  const common = { txHash: tx.hash, block: header.number, timestamp: header.timestamp, sender: tx.from }
  const found: Array<{ index: number; item: Activity }> = []
  let transfers: Array<{ index: number; transfer: Transfer }> = []
  let isEthLogged = false
  /** Of modules, that have begun and not ended: one can call another. `from`: so many transfers were before it */
  const begun: Array<ModuleCall & { module: string; from: number }> = []
  /** What a module executed last */
  let last: Extract<Activity, { kind: 'module' }> | undefined

  const getEth = (to: string, value: string): Transfer[] =>
    value === '0' || isSafe(to) ? [] : [{ type: 'eth', from: safeAddress, to, value }]

  const takeTransfers = (from = 0) => {
    // What began before has only what comes from here on
    begun.forEach((call) => (call.from = Math.min(call.from, from)))
    return transfers.splice(from).map(({ transfer }) => transfer)
  }

  for (const log of tx.logs) {
    const [topic] = log.topics
    const spent = ALLOWANCE_EVENTS[topic]
    if (
      spent &&
      log.address.toLowerCase() === ALLOWANCE_MODULE &&
      log.topics[1] &&
      isSafe(topicAddress(log.topics[1]))
    ) {
      const values = decode(spent, log.data)
      if (values && last?.isSuccess && last.module.toLowerCase() === ALLOWANCE_MODULE) {
        const [delegate, token, to, value] = values
        // Not twice where the Safe logged the call as well
        if (token === constants.AddressZero && !last.moduleCall) last.transfers.push(...getEth(to, value.toString()))
        last.delegate = delegate
        last = undefined
      }
      continue
    }
    if (!isSafe(log.address)) {
      parseTransfers(log)
        .filter(({ from, to }) => isSafe(from) || isSafe(to))
        .forEach((transfer) => transfers.push({ index: log.index, transfer }))
      continue
    }

    if (topic === MODULE_CALL) {
      const values = decode(['address', 'address', 'uint256', 'bytes', 'uint8'], log.data)
      // An operation is 0 or 1, though any small number fits
      if (!values || values[4] > 1) {
        onUnreadable()
        continue
      }
      const [moduleAddress, to, value, data, operation] = values
      begun.push({ module: moduleAddress, to, value: value.toString(), data, operation, from: transfers.length })
      continue
    }

    const words = SAFE_EVENTS[topic]
    if (words === undefined) continue
    if (!hasForm(log, words) || (topic === SAFE_RECEIVED && log.topics.length !== 2)) {
      onUnreadable()
      continue
    }

    const activity = { ...common, id: `${tx.hash}-${log.index}` }
    if (topic === SAFE_RECEIVED) {
      const from = topicAddress(log.topics[1])
      const value = BigNumber.from(hexDataSlice(log.data, 0, 32)).toString()
      isEthLogged = true
      transfers.push({ index: log.index, transfer: { type: 'eth', from, to: safeAddress, value } })
    } else if (topic === EXECUTION_SUCCESS || topic === EXECUTION_FAILURE) {
      // Indexed since 1.4.1
      const safeTxHash = log.topics[1] ?? hexDataSlice(log.data, 0, 32)
      const isSuccess = topic === EXECUTION_SUCCESS
      const call = { input: tx.input, isDirect: isSafe(tx.to) }
      const item: Activity = {
        ...activity,
        kind: 'execution',
        safeTxHash,
        isSuccess,
        ...call,
        transfers: takeTransfers(),
      }
      found.push({ index: log.index, item })
    } else if (topic === MODULE_SUCCESS || topic === MODULE_FAILURE) {
      const moduleAddress = log.topics[1] ? topicAddress(log.topics[1]) : getAddress(hexDataSlice(log.data, 12, 32))
      const isSuccess = topic === MODULE_SUCCESS
      const { module: caller, from, ...moduleCall } = begun.at(-1) ?? {}
      const isLogged = caller === moduleAddress
      if (isLogged) begun.pop()
      const call = isLogged ? (moduleCall as ModuleCall) : undefined
      // With DELEGATECALL the value is only what the code is told
      const eth = call && isSuccess && call.operation === 0 ? getEth(call.to, call.value) : []
      // What failed moved nothing: what was moved before it is of something else. Where the Safe does not log when a call
      // begins, that can be the call around it, so the next one that succeeds has it
      const moved = isSuccess ? [...eth, ...takeTransfers(isLogged ? from : 0)] : []
      last = {
        ...activity,
        kind: 'module',
        module: moduleAddress,
        isSuccess,
        transfers: moved,
        ...(call && { moduleCall: call }),
      }
      found.push({ index: log.index, item: last })
    }
  }

  // Safes older than 1.3.0 do not log the ETH they receive
  const value = tx.value.toString()
  if (isSafe(tx.to) && value !== '0' && !isEthLogged) {
    transfers.push({ index: -1, transfer: { type: 'eth', from: tx.from, to: safeAddress, value } })
  }

  transfers.forEach(({ index, transfer }, i) => {
    const item: Activity = { ...common, id: `${tx.hash}-${index}-${i}`, kind: 'transfer', transfers: [transfer] }
    found.push({ index, item })
  })
  return sortBy(found, 'index')
    .reverse()
    .map(({ item }) => item)
}
