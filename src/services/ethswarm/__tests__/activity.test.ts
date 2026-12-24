import { defaultAbiCoder, getAddress, hexConcat, hexZeroPad, id } from 'ethers/lib/utils'
import { readActivity } from '../activity'
import type { SwarmTransaction } from '../client'
import { EXECUTION_FAILURE, EXECUTION_SUCCESS, SAFE_RECEIVED } from '../history'

const address = (n: number) => getAddress(hexZeroPad(`0x${n.toString(16)}`, 20))
const topic = (value: string) => hexZeroPad(value, 32)
const word = (value: number) => defaultAbiCoder.encode(['uint256'], [value])

const SAFE = address(0x5afe)
const OTHER = address(0x99)
const TOKEN = address(0x70)
const HASH = id('safe tx')

type Log = Omit<SwarmTransaction['tx']['logs'][number], 'index'>
const TRANSFER = id('Transfer(address,address,uint256)')
const transfer = (from: string, to: string, value: number, token = TOKEN): Log => ({
  address: token,
  topics: [TRANSFER, topic(from), topic(to)],
  data: word(value),
})

const read = (logs: Log[], tx: Partial<SwarmTransaction['tx']> = {}, onUnreadable?: () => void) => {
  const transaction = {
    header: { number: 100, timestamp: 1000 },
    tx: {
      hash: '0xabc',
      from: OTHER,
      to: TOKEN,
      value: BigInt(0),
      input: '0x',
      status: 1,
      logs: logs.map((log, i) => ({ ...log, index: i + 7 })),
      ...tx,
    },
  }
  return readActivity(SAFE.toLowerCase(), transaction, onUnreadable)
}

describe('readActivity', () => {
  it('reads executions of either form of the event, each with the transfers before it', () => {
    const items = read([
      transfer(SAFE, OTHER, 1),
      { address: SAFE, topics: [EXECUTION_SUCCESS, HASH], data: word(0) },
      transfer(OTHER, address(1), 5),
      { address: SAFE, topics: [EXECUTION_FAILURE], data: hexConcat([HASH, word(0)]) },
      transfer(OTHER, SAFE, 2),
    ])

    expect(items.map(({ kind }) => kind)).toEqual(['transfer', 'execution', 'execution'])
    expect(items[0].transfers).toEqual([{ type: 'erc20', token: TOKEN, from: OTHER, to: SAFE, value: '2' }])
    expect(items[1]).toMatchObject({ isSuccess: false, safeTxHash: HASH, transfers: [] })
    expect(items[2]).toMatchObject({ isSuccess: true, safeTxHash: HASH, block: 100, timestamp: 1000, sender: OTHER })
    expect(items[2].transfers).toHaveLength(1)
    expect(new Set(items.map((item) => item.id)).size).toBe(3)
  })

  it('leaves out an event of the Safe without the standard form, and nothing else', () => {
    const MODULE = id('ExecutionFromModuleSuccess(address)')
    const odd = [
      { topics: [SAFE_RECEIVED], data: word(9) },
      { topics: [SAFE_RECEIVED, topic(OTHER)], data: '0x' },
      { topics: [EXECUTION_SUCCESS], data: '0x' },
      { topics: [EXECUTION_FAILURE, HASH], data: '0x01' },
      { topics: [MODULE], data: '0x01' },
      { topics: [MODULE, topic(OTHER), topic(OTHER)], data: '0x' },
    ].map((log) => ({ address: SAFE, ...log }))
    const onUnreadable = jest.fn()
    const items = read(
      [
        ...odd,
        // Any other event of a Safe is none that the history shows
        { address: SAFE, topics: [id('AddedOwner(address)')], data: '0x' },
        { address: SAFE, topics: [], data: '0x' },
        { address: SAFE, topics: [EXECUTION_SUCCESS, HASH], data: word(0) },
      ],
      {},
      onUnreadable,
    )
    expect(items.map(({ kind }) => kind)).toEqual(['execution'])
    expect(onUnreadable).toHaveBeenCalledTimes(odd.length)
  })

  it('shows the ETH of a transaction whose event for it has not the form', () => {
    const odd = { address: SAFE, topics: [SAFE_RECEIVED], data: word(9) }
    expect(read([odd], { to: SAFE, value: BigInt(9) })).toMatchObject([{ transfers: [{ type: 'eth', value: '9' }] }])
  })

  it('reads what a module executed', () => {
    const logs = [
      transfer(SAFE, OTHER, 3),
      { address: SAFE, topics: [id('ExecutionFromModuleSuccess(address)'), topic(address(0xd0))], data: '0x' },
    ]
    expect(read(logs)).toEqual([
      expect.objectContaining({
        kind: 'module',
        module: address(0xd0),
        isSuccess: true,
        transfers: [expect.anything()],
      }),
    ])
  })

  it('reads ETH received, once, whether the Safe logs it or not', () => {
    const received = { address: SAFE, topics: [SAFE_RECEIVED, topic(OTHER)], data: word(9) }
    const eth = { type: 'eth', from: OTHER, to: SAFE.toLowerCase(), value: '9' }
    expect(read([received], { to: SAFE, value: BigInt(9) }).map((item) => item.transfers)).toEqual([[eth]])
    expect(read([], { to: SAFE, value: BigInt(9) }).map((item) => item.transfers)).toEqual([[eth]])
  })

  it('reads NFTs', () => {
    const items = read([
      { address: TOKEN, topics: [TRANSFER, topic(OTHER), topic(SAFE), topic('0x2a')], data: '0x' },
      {
        address: TOKEN,
        topics: [
          id('TransferSingle(address,address,address,uint256,uint256)'),
          topic(OTHER),
          topic(OTHER),
          topic(SAFE),
        ],
        data: hexConcat([word(1), word(2)]),
      },
      {
        address: TOKEN,
        topics: [
          ...[id('TransferBatch(address,address,address,uint256[],uint256[])'), topic(OTHER)],
          ...[topic(SAFE), topic(OTHER)],
        ],
        data: defaultAbiCoder.encode(
          ['uint256[]', 'uint256[]'],
          [
            [3, 4],
            [5, 6],
          ],
        ),
      },
    ]).reverse()

    const nft = { token: TOKEN, from: OTHER, to: SAFE }
    const back = { token: TOKEN, from: SAFE, to: OTHER }
    expect(items.flatMap((item) => item.transfers)).toEqual([
      { type: 'erc721', ...nft, tokenId: '42', value: '1' },
      { type: 'erc1155', ...nft, tokenId: '1', value: '2' },
      { type: 'erc1155', ...back, tokenId: '3', value: '5' },
      { type: 'erc1155', ...back, tokenId: '4', value: '6' },
    ])
    expect(new Set(items.map((item) => item.id)).size).toBe(4)
  })

  it('has nothing for a failed transaction, others’ transfers, or logs that are not what they claim', () => {
    expect(read([], { to: SAFE, value: BigInt(9), status: 0 })).toEqual([])
    expect(read([transfer(OTHER, address(1), 1)])).toEqual([])
    expect(read([{ ...transfer(OTHER, SAFE, 1), data: '0x' }])).toEqual([])
    const batch = id('TransferBatch(address,address,address,uint256[],uint256[])')
    const huge = hexConcat([word(64), word(64), word(2 ** 40)])
    expect(read([{ address: TOKEN, topics: [batch, topic(OTHER), topic(OTHER), topic(SAFE)], data: huge }])).toEqual([])
  })
})
