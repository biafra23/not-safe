import { BigNumber } from 'ethers'
import { getAddress, hexDataLength, hexDataSlice, id } from 'ethers/lib/utils'
import type { SwarmTransaction } from './client'

const TRANSFER = id('Transfer(address,address,uint256)')
const TRANSFER_SINGLE = id('TransferSingle(address,address,address,uint256,uint256)')
const TRANSFER_BATCH = id('TransferBatch(address,address,address,uint256[],uint256[])')

type Moved = { from: string; to: string; value: string }

/** What moved from or to the Safe. ETH a Safe sends leaves no log, so it is only known from the executed call */
export type Transfer =
  | (Moved & { type: 'eth' })
  | (Moved & { type: 'erc20'; token: string })
  | (Moved & { type: 'erc721' | 'erc1155'; token: string; tokenId: string })

type TokenLog = Pick<SwarmTransaction['tx']['logs'][number], 'address' | 'topics' | 'data'>

const topicAddress = (topic: string) => getAddress(hexDataSlice(topic, 12))
const word = (data: string, i: number) => BigNumber.from(hexDataSlice(data, i * 32, i * 32 + 32))
const wordArray = (data: string, i: number): string[] => {
  const start = word(data, i).toNumber() / 32
  return Array.from({ length: word(data, start).toNumber() }, (_, n) => word(data, start + 1 + n).toString())
}

const MAX_BATCH_BYTES = 64 * 1024

/**
 * The transfers that a log of a token contract says it made: none, one, or for `TransferBatch` several. Any contract
 * can emit these events, with any addresses and data: what does not have the standard's form is no transfer.
 */
export const parseTransfers = ({ address: token, topics, data }: TokenLog): Transfer[] => {
  try {
    if (topics[0] === TRANSFER && topics.length === 3 && hexDataLength(data) === 32) {
      const [from, to] = topics.slice(1).map(topicAddress)
      return [{ type: 'erc20', token, from, to, value: BigNumber.from(data).toString() }]
    }
    if (topics[0] === TRANSFER && topics.length === 4) {
      const [from, to] = topics.slice(1, 3).map(topicAddress)
      return [{ type: 'erc721', token, from, to, value: '1', tokenId: BigNumber.from(topics[3]).toString() }]
    }
    if ((topics[0] !== TRANSFER_SINGLE && topics[0] !== TRANSFER_BATCH) || topics.length !== 4) return []
    if (hexDataLength(data) > MAX_BATCH_BYTES) return []

    const [from, to] = topics.slice(2, 4).map(topicAddress)
    const isSingle = topics[0] === TRANSFER_SINGLE
    const ids = isSingle ? [word(data, 0).toString()] : wordArray(data, 0)
    const values = isSingle ? [word(data, 1).toString()] : wordArray(data, 1)
    if (ids.length !== values.length) return []
    return ids.map((tokenId, i) => ({ type: 'erc1155', token, from, to, tokenId, value: values[i] }))
  } catch {
    return []
  }
}
