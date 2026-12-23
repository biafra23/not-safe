import { getAddress, hexDataSlice, id } from 'ethers/lib/utils'
import { BigNumber } from 'ethers'
import type { SwarmTransaction } from './client'
import { EXECUTION_FAILURE, EXECUTION_SUCCESS, SAFE_RECEIVED } from './history'
import { parseTransfers, type Transfer } from './transfers'

/** The roles of an address in a transaction, as bits, that eth2swarm's address index names */
export const ROLE = { TO: 0x02, EMITTER: 0x04, TOPIC: 0x08, TRACE: 0x20 }

const MODULE_SUCCESS = id('ExecutionFromModuleSuccess(address)')
const MODULE_FAILURE = id('ExecutionFromModuleFailure(address)')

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
  | { kind: 'module'; module: string; isSuccess: boolean }
  /** Sent to the Safe, or taken from it by someone it allowed to */
  | { kind: 'transfer' }
)

const topicAddress = (topic: string) => getAddress(hexDataSlice(topic, 12))

/**
 * What a verified transaction did to a Safe, newest first. The Safe logs an execution after all that happened in it,
 * so the transfers before that log, and after the previous such log, belong to it.
 */
export const readActivity = (safeAddress: string, { tx, header }: SwarmTransaction): Activity[] => {
  // Whatever failed as a whole did nothing
  if (tx.status === 0) return []

  const isSafe = (address: string | null) => address?.toLowerCase() === safeAddress.toLowerCase()
  const common = { txHash: tx.hash, block: header.number, timestamp: header.timestamp, sender: tx.from }
  const found: Activity[] = []
  let transfers: Array<{ index: number; transfer: Transfer }> = []

  const takeTransfers = () => {
    const taken = transfers.map(({ transfer }) => transfer)
    transfers = []
    return taken
  }

  for (const log of tx.logs) {
    const [topic] = log.topics
    if (!isSafe(log.address)) {
      parseTransfers(log)
        .filter(({ from, to }) => isSafe(from) || isSafe(to))
        .forEach((transfer) => transfers.push({ index: log.index, transfer }))
      continue
    }

    const activity = { ...common, id: `${tx.hash}-${log.index}` }
    if (topic === SAFE_RECEIVED) {
      const from = topicAddress(log.topics[1])
      const value = BigNumber.from(log.data).toString()
      transfers.push({ index: log.index, transfer: { type: 'eth', from, to: safeAddress, value } })
    } else if (topic === EXECUTION_SUCCESS || topic === EXECUTION_FAILURE) {
      // Indexed since 1.4.1
      const safeTxHash = log.topics[1] ?? hexDataSlice(log.data, 0, 32)
      const isSuccess = topic === EXECUTION_SUCCESS
      const call = { input: tx.input, isDirect: isSafe(tx.to) }
      found.push({ ...activity, kind: 'execution', safeTxHash, isSuccess, ...call, transfers: takeTransfers() })
    } else if (topic === MODULE_SUCCESS || topic === MODULE_FAILURE) {
      const moduleAddress = log.topics[1] ? topicAddress(log.topics[1]) : getAddress(hexDataSlice(log.data, 12, 32))
      const isSuccess = topic === MODULE_SUCCESS
      found.push({ ...activity, kind: 'module', module: moduleAddress, isSuccess, transfers: takeTransfers() })
    }
  }

  // Safes older than 1.3.0 do not log the ETH they receive
  const value = tx.value.toString()
  if (
    isSafe(tx.to) &&
    value !== '0' &&
    !tx.logs.some((log) => isSafe(log.address) && log.topics[0] === SAFE_RECEIVED)
  ) {
    transfers.push({ index: -1, transfer: { type: 'eth', from: tx.from, to: safeAddress, value } })
  }

  transfers.forEach(({ index, transfer }, i) => {
    found.push({ ...common, id: `${tx.hash}-${index}-${i}`, kind: 'transfer', transfers: [transfer] })
  })
  return found.reverse()
}
