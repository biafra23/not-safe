import { defaultAbiCoder, hexDataSlice, id } from 'ethers/lib/utils'
import { splitMultiSend } from '@/services/tx/decodeCall'
import type { SwarmTransaction } from './client'
import { EXECUTION_SUCCESS } from './history'
import { WETH } from './prices'
import { parseTransfers } from './transfers'

const APPROVAL = id('Approval(address,address,uint256)')
/** `execTransaction(...)` and `multiSend(bytes)` */
const EXEC_TRANSACTION = '0x6a761202'
const MULTI_SEND = '0x8d80ff0a'
const MAX_DEPTH = 3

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

const NOBODY = `0x${'0'.repeat(40)}`

/** Well-known tokens that log the creation and the end of tokens as no transfer: WETH's wrapping, and MKR's */
const OWN_EVENTS: Record<string, { created: string; ended: string } | undefined> = {
  [WETH]: { created: id('Deposit(address,uint256)'), ended: id('Withdrawal(address,uint256)') },
  '0x9f8f72aa9304c8b593d555f12ef6589cc3a579a2': {
    created: id('Mint(address,uint256)'),
    ended: id('Burn(address,uint256)'),
  },
}

/** Such an event as a transfer from or to nobody, which other tokens log */
const parseOwnEvent = ({ address, topics, data, index }: Log): TokenTransfer | undefined => {
  const token = address.toLowerCase()
  const events = OWN_EVENTS[token]
  const isCreated = topics[0] === events?.created
  if (!events || topics.length !== 2 || (!isCreated && topics[0] !== events.ended)) return
  const owner = `0x${topics[1].slice(-40).toLowerCase()}`
  const [from, to] = isCreated ? [NOBODY, owner] : [owner, NOBODY]
  return { type: 'erc20', token, from, to, value: BigInt(data), logIndex: index }
}

/** The token transfers from or to `owner` in a verified transaction, in the order they happened */
export const readTransfers = (owner: string, { tx }: SwarmTransaction): TokenTransfer[] => {
  // Whatever failed as a whole did nothing
  if (tx.status === 0) return []

  return tx.logs.flatMap((log) => {
    const own = parseOwnEvent(log)
    if (own) return [own.from, own.to].includes(owner.toLowerCase()) ? own : []
    return parseTransfers(log).flatMap((transfer) => {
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
    })
  })
}

type Log = SwarmTransaction['tx']['logs'][number]

type Call = { to: string; data: string; operation: number }

/** The contracts that an executed call of a Safe addresses, in a batch each one. Lower case */
const getTargets = ({ to, data, operation }: Call, depth = 0): string[] => {
  if (operation === 0) return [to.toLowerCase()]
  if (!data.startsWith(MULTI_SEND) || depth >= MAX_DEPTH) return []
  try {
    const [batch] = defaultAbiCoder.decode(['bytes'], hexDataSlice(data, 4))
    return (splitMultiSend(batch) ?? []).flatMap((call) =>
      getTargets({ to: call.to, data: call.data ?? '0x', operation: call.operation }, depth + 1),
    )
  } catch {
    return []
  }
}

/**
 * The contracts with a log about the Safe, whatever event it is: some change a balance without a `Transfer`
 */
export const readNamingContracts = (safe: string, { tx }: SwarmTransaction): string[] => {
  const address = safe.slice(2).toLowerCase()
  return tx.logs
    .filter(({ topics }) => topics.slice(1).some((topic) => topic.toLowerCase().endsWith(address)))
    .map((log) => log.address.toLowerCase())
}

/**
 * The tokens that a Safe moved or approved by calling them itself, as its owners signed. Not those that only have a
 * log in such a transaction: every contract that is called on the way can emit one that names the Safe. So what a swap
 * pays out does not count.
 */
export const readUsedTokens = (safe: string, transaction: SwarmTransaction): string[] => {
  const { tx } = transaction
  const address = safe.toLowerCase()
  const isExecution =
    tx.status !== 0 &&
    tx.to?.toLowerCase() === address &&
    tx.logs.some((log) => log.address.toLowerCase() === address && log.topics[0] === EXECUTION_SUCCESS)
  if (!isExecution || !tx.input.startsWith(EXEC_TRANSACTION)) return []

  let targets: string[]
  try {
    // Only what comes before the signatures, whose form the contract is less strict about than ethers
    const [to, , data, operation] = defaultAbiCoder.decode(
      ['address', 'uint256', 'bytes', 'uint8'],
      hexDataSlice(tx.input, 4),
    )
    targets = getTargets({ to, data, operation })
  } catch {
    return []
  }

  const approved = tx.logs.filter(
    ({ topics }) => topics[0] === APPROVAL && topics[1]?.toLowerCase().endsWith(address.slice(2)),
  )
  return readTransfers(safe, transaction)
    .map(({ token }) => token)
    .concat(approved.map((log) => log.address.toLowerCase()))
    .filter((token) => targets.includes(token))
}
