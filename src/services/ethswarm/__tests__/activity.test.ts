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

  describe('ETH that a module sent', () => {
    const MODULE = address(0xd0)
    const LIMITS = '0xCFbFaC74C26F8647cBDb8c5caf80BB5b32E43134'
    const ended = (module: string, name = 'ExecutionFromModuleSuccess'): Log => ({
      address: SAFE,
      topics: [id(`${name}(address)`), topic(module)],
      data: '0x',
    })
    const began = (module: string, to: string, value: number, { data = '0x', operation = 0 } = {}): Log => ({
      address: SAFE,
      topics: [id('SafeModuleTransaction(address,address,uint256,bytes,uint8)')],
      data: defaultAbiCoder.encode(
        ['address', 'address', 'uint256', 'bytes', 'uint8'],
        [module, to, value, data, operation],
      ),
    })
    const spent = (token: string, to: string, value: number, { safe = SAFE, by = LIMITS } = {}): Log => ({
      address: by,
      topics: [id('ExecuteAllowanceTransfer(address,address,address,address,uint96,uint16)'), topic(safe)],
      data: defaultAbiCoder.encode(
        ['address', 'address', 'address', 'uint96', 'uint16'],
        [address(0xde), token, to, value, 1],
      ),
    })
    const eth = (to: string, value: number) => ({ type: 'eth', from: SAFE.toLowerCase(), to, value: String(value) })

    it('is read from the call where the Safe logs it', () => {
      const [item] = read([began(MODULE, OTHER, 5, { data: '0x12' }), transfer(SAFE, OTHER, 3), ended(MODULE)])
      expect(item).toMatchObject({
        moduleCall: { to: OTHER, value: '5', data: '0x12', operation: 0 },
        transfers: [eth(OTHER, 5), { type: 'erc20' }],
      })
    })

    it('is none if it failed, came back to the Safe, or is only what a DELEGATECALL was told', () => {
      const none = [
        [began(MODULE, OTHER, 5), ended(MODULE, 'ExecutionFromModuleFailure')],
        [began(MODULE, SAFE, 5), ended(MODULE)],
        [began(MODULE, OTHER, 5, { operation: 1 }), ended(MODULE)],
        [began(MODULE, OTHER, 0), ended(MODULE)],
      ]
      for (const logs of none) expect(read(logs)).toMatchObject([{ kind: 'module', transfers: [] }])
    })

    it('leaves what was moved before a failed call to itself', () => {
      const logs = [transfer(OTHER, SAFE, 3), ended(MODULE, 'ExecutionFromModuleFailure')]
      expect(read(logs)).toMatchObject([
        { kind: 'module', isSuccess: false, transfers: [] },
        { kind: 'transfer', transfers: [{ type: 'erc20', value: '3' }] },
      ])
    })

    it('leaves it to itself where another call follows, unless that is the one around it', () => {
      const failed = ended(MODULE, 'ExecutionFromModuleFailure')
      const own = [began(MODULE, OTHER, 0), transfer(SAFE, OTHER, 4), ended(MODULE)]
      expect(read([transfer(OTHER, SAFE, 3), began(MODULE, OTHER, 0), failed, ...own])).toMatchObject([
        { kind: 'module', isSuccess: true, transfers: [{ value: '4' }] },
        { kind: 'module', isSuccess: false, transfers: [] },
        { kind: 'transfer', transfers: [{ value: '3' }] },
      ])
      // Where the Safe does not log when a call begins, the one that failed may be in the other
      expect(read([transfer(SAFE, OTHER, 3), failed, ended(OTHER)])).toMatchObject([
        { module: OTHER, transfers: [{ value: '3' }] },
        { module: MODULE, transfers: [] },
      ])
      const around = [began(OTHER, TOKEN, 0), transfer(SAFE, OTHER, 3), began(MODULE, OTHER, 0), failed, ended(OTHER)]
      expect(read(around)).toMatchObject([
        { module: OTHER, isSuccess: true, transfers: [{ value: '3' }] },
        { module: MODULE, isSuccess: false, transfers: [] },
      ])
    })

    it('does not take what the call around it moved', () => {
      const second = address(0xd1)
      const inner = [began(second, TOKEN, 0), transfer(SAFE, OTHER, 4), ended(second)]
      expect(read([began(MODULE, OTHER, 0), transfer(SAFE, OTHER, 3), ...inner, ended(MODULE)])).toMatchObject([
        { module: MODULE, transfers: [{ value: '3' }] },
        { module: second, transfers: [{ value: '4' }] },
      ])
    })

    it('is left with what it moved after something else in it', () => {
      const execution = { address: SAFE, topics: [EXECUTION_SUCCESS, HASH], data: word(0) }
      for (const inner of [execution, ended(address(0xd1))]) {
        const before = [transfer(OTHER, SAFE, 1), began(MODULE, OTHER, 0)]
        const items = read([...before, inner, transfer(SAFE, OTHER, 2), ended(MODULE)])
        expect(items).toMatchObject([{ module: MODULE, transfers: [{ value: '2' }] }, { transfers: [{ value: '1' }] }])
      }
    })

    it('belongs to the right one where a module calls another', () => {
      const second = address(0xd1)
      const logs = [began(MODULE, OTHER, 1), began(second, TOKEN, 2), ended(second), ended(MODULE)]
      expect(read(logs)).toMatchObject([
        { module: MODULE, transfers: [eth(OTHER, 1)] },
        { module: second, transfers: [eth(TOKEN, 2)] },
      ])
      // One that nothing was logged for gets nothing of another
      expect(read([began(MODULE, OTHER, 1), ended(second)])[0]).not.toHaveProperty('moduleCall')
    })

    it('is read from what the module of the spending limits logs', () => {
      const zero = address(0)
      expect(read([ended(LIMITS), spent(zero, OTHER, 4)])).toMatchObject([
        { kind: 'module', delegate: address(0xde), transfers: [eth(OTHER, 4)] },
      ])
      // Once where both log it
      expect(read([began(LIMITS, OTHER, 4), ended(LIMITS), spent(zero, OTHER, 4)])).toMatchObject([
        { delegate: address(0xde), transfers: [eth(OTHER, 4)] },
      ])
      // The token's own log tells of a token
      expect(read([transfer(SAFE, OTHER, 4), ended(LIMITS), spent(TOKEN, OTHER, 4)])).toMatchObject([
        { delegate: address(0xde), transfers: [{ type: 'erc20' }] },
      ])
    })

    it('is not read from an event of another contract, Safe or module', () => {
      const zero = address(0)
      for (const logs of [
        [ended(LIMITS), spent(zero, OTHER, 4, { by: OTHER })],
        [ended(LIMITS), spent(zero, OTHER, 4, { safe: OTHER })],
        [ended(MODULE), spent(zero, OTHER, 4)],
        [ended(LIMITS, 'ExecutionFromModuleFailure'), spent(zero, OTHER, 4)],
        [ended(LIMITS), { ...spent(zero, OTHER, 4), data: '0x12' }],
      ]) {
        const items = read(logs)
        expect(items).toMatchObject([{ kind: 'module', transfers: [] }])
        expect(items[0]).not.toHaveProperty('delegate')
      }
    })

    const call = began(MODULE, OTHER, 5)
    it.each([
      ['too short', { ...call, data: word(1) }],
      ['more than an address', { ...call, data: `0x01${call.data.slice(4)}` }],
      ['an unknown operation', began(MODULE, OTHER, 5, { operation: 2 })],
    ])('says that a call cannot be read: %s', (_, odd) => {
      const onUnreadable = jest.fn()
      expect(read([odd, ended(MODULE)], {}, onUnreadable)).toMatchObject([{ kind: 'module', transfers: [] }])
      expect(onUnreadable).toHaveBeenCalledTimes(1)
    })
  })

  it('reads ETH received, once, whether the Safe logs it or not', () => {
    const received = { address: SAFE, topics: [SAFE_RECEIVED, topic(OTHER)], data: word(9) }
    const eth = { type: 'eth', from: OTHER, to: SAFE.toLowerCase(), value: '9' }
    expect(read([received], { to: SAFE, value: BigInt(9) }).map((item) => item.transfers)).toEqual([[eth]])
    expect(read([], { to: SAFE, value: BigInt(9) }).map((item) => item.transfers)).toEqual([[eth]])
  })

  it('has the ETH that came with the transaction as the first of it', () => {
    const topics = [id('ExecutionFromModuleFailure(address)'), topic(address(0xd0))]
    const items = read([{ address: SAFE, topics, data: '0x' }], { to: SAFE, value: BigInt(9) })
    expect(items).toMatchObject([{ kind: 'module' }, { kind: 'transfer', transfers: [{ value: '9' }] }])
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
