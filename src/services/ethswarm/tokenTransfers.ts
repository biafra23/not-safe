import { id } from 'ethers/lib/utils'
import type { SwarmTransaction } from './client'
import { EXECUTION_SUCCESS } from './history'
import { parseTransfers } from './transfers'

const APPROVAL = id('Approval(address,address,uint256)')

/** Lower-case addresses. `tokenId` is only there for an NFT, and `value` is its number of copies */
export type TokenTransfer = {
  type: 'erc20' | 'erc721' | 'erc1155'
  token: string
  from: string
  to: string
  value: bigint
  tokenId?: bigint
  logIndex: number
}

/** The token transfers from or to `owner` in a verified transaction, in the order they happened */
export const readTransfers = (owner: string, { tx }: SwarmTransaction): TokenTransfer[] => {
  // Whatever failed as a whole did nothing
  if (tx.status === 0) return []

  return tx.logs.flatMap((log) =>
    parseTransfers(log).flatMap((transfer) => {
      const [from, to] = [transfer.from.toLowerCase(), transfer.to.toLowerCase()]
      if (transfer.type === 'eth' || (from !== owner.toLowerCase() && to !== owner.toLowerCase())) return []
      return {
        type: transfer.type,
        token: transfer.token.toLowerCase(),
        from,
        to,
        value: BigInt(transfer.value),
        tokenId: 'tokenId' in transfer ? BigInt(transfer.tokenId) : undefined,
        logIndex: log.index,
      }
    }),
  )
}

/**
 * The tokens that a Safe itself moved or approved. Anyone can emit a log that names the Safe, but in a call of the
 * Safe that its owners signed there are only the logs of what they chose to call. A transaction that calls the Safe
 * through another contract proves nothing, as that one can emit anything besides.
 */
export const readUsedTokens = (safe: string, transaction: SwarmTransaction): string[] => {
  const { tx } = transaction
  const address = safe.toLowerCase()
  const isExecution =
    tx.status !== 0 &&
    tx.to?.toLowerCase() === address &&
    tx.logs.some((log) => log.address.toLowerCase() === address && log.topics[0] === EXECUTION_SUCCESS)
  if (!isExecution) return []

  const approved = tx.logs.filter(
    ({ topics }) => topics[0] === APPROVAL && topics[1]?.toLowerCase().endsWith(address.slice(2)),
  )
  return readTransfers(safe, transaction)
    .map(({ token }) => token)
    .concat(approved.map((log) => log.address.toLowerCase()))
}
