import { defaultAbiCoder, hexConcat, hexZeroPad, id, solidityPack } from 'ethers/lib/utils'
import { Safe__factory } from '@/types/contracts'
import type { SwarmEntry, SwarmTransaction } from '../client'
import { EXECUTION_SUCCESS } from '../history'
import { KNOWN_TOKENS } from '../knownTokens'
import { SwarmReadError } from '../reader'
import { CALLS, decodeText } from '../tokenCalls'
import { getAmount, isTrusted, _MAX_IDS, readOwnedIds, _RETRY_DELAYS, ROUND, TokenFinder } from '../tokenFinder'

const SAFE = '0x0000000000000000000000000000000000005afe'
const OTHER = '0x00000000000000000000000000000000000000ff'
const TOKEN = '0x1000000000000000000000000000000000000001'
const NFT = '0x2000000000000000000000000000000000000002'
const USDC = KNOWN_TOKENS.find(({ symbol }) => symbol === 'USDC')!.address

const TOPIC = 0x08
const EXECUTED = 0x0e
const BASE = 200
const base = { block: BASE, blockHash: '0x', timestamp: 1, firstBlock: 100, lastBlock: 300, lastTimestamp: 1 }

type Log = SwarmTransaction['tx']['logs'][number]
const uint = (value: number | bigint) => hexZeroPad(`0x${value.toString(16)}`, 32)
const text = (value: string) => defaultAbiCoder.encode(['string'], [value])
const log = (address: string, topics: string[], data = '0x') => ({ address, topics, data, index: 0 })

const TRANSFER = id('Transfer(address,address,uint256)')
const erc20 = (token: string, from: string, to: string, value: number) =>
  log(token, [TRANSFER, hexZeroPad(from, 32), hexZeroPad(to, 32)], uint(value))
const erc721 = (token: string, from: string, to: string, tokenId: number) =>
  log(token, [TRANSFER, hexZeroPad(from, 32), hexZeroPad(to, 32), uint(tokenId)])
const erc1155 = (token: string, from: string, to: string, tokenId: number, value: number) =>
  log(
    token,
    [id('TransferSingle(address,address,address,uint256,uint256)'), ...[from, from, to].map((a) => hexZeroPad(a, 32))],
    defaultAbiCoder.encode(['uint256', 'uint256'], [tokenId, value]),
  )
const execution = log(SAFE, [EXECUTION_SUCCESS], uint(0))

const safeInterface = Safe__factory.createInterface()
/** What the owners signed: a call of `to`, or with several a batch */
const execute = (...targets: string[]) => {
  const zero = hexZeroPad('0x', 20)
  const calls = targets.map((to) => solidityPack(['uint8', 'address', 'uint256', 'uint256'], [0, to, 0, 0]))
  const isBatch = targets.length > 1
  const data = isBatch ? `0x8d80ff0a${defaultAbiCoder.encode(['bytes'], [hexConcat(calls)]).slice(2)}` : '0x'
  const args = [isBatch ? OTHER : targets[0], 0, data, isBatch ? 1 : 0, 0, 0, 0, zero, zero, '0x']
  return safeInterface.encodeFunctionData('execTransaction', args as any)
}

type Tx = {
  block: number
  input?: string
  logs: Log[]
  to?: string
  roles?: number
  status?: number
  state?: SwarmEntry['state']
}

/** `answers`: by contract and calldata. A contract without the answer reverts, and all others have a balance of 0 */
const setup = (
  txs: Tx[],
  answers: Record<string, Record<string, string>> = {},
  hadNone?: (token: string) => Promise<boolean>,
  missing: number[] = [],
  getBalanceBlock?: (token: string) => number,
) => {
  const now = { ...base }
  const newestFirst = [...txs].sort((a, b) => b.block - a.block)
  const entries = jest.fn(async (_: string, before: { block: number } | null, limit: number) => {
    const rest = newestFirst.filter(({ block }) => !before || block < before.block)
    return {
      entries: rest
        .slice(0, limit)
        .map(({ block, roles = TOPIC, state = 'claim' as const }) => ({ block, slot: 1, roles, state })),
      more: rest.length > limit,
      indexFirst: 100,
      blocksFirst: 100,
    }
  })
  const transaction = jest.fn(async ({ block }: { block: number }): Promise<SwarmTransaction> => {
    if (missing.includes(block)) throw Object.assign(new Error('not there'), { name: 'Missing' })
    const { logs, to = TOKEN, status = 1, input = '0x' } = txs.find((tx) => tx.block === block)!
    return {
      header: { number: block, timestamp: block },
      tx: {
        hash: uint(block),
        from: OTHER,
        to,
        value: BigInt(0),
        input,
        status,
        logs: logs.map((item, index) => ({ ...item, index })),
      },
    }
  })
  const call = jest.fn(async (to: string, data: string) => {
    const contract = answers[to]
    if (!contract && KNOWN_TOKENS.some(({ address }) => address === to)) return uint(0)
    if (!contract?.[data]) throw new SwarmReadError('execution reverted', 3)
    return contract[data]
  })
  const finder = new TokenFinder(
    {
      getBase: () => ({ ...now, snapshot: hadNone && { block: 150, timestamp: 0 } }),
      history: { entries, transaction, reach: jest.fn() },
      call,
      hadNone,
      getBalanceBlock,
    },
    SAFE,
  )
  /** Goes to a newer block, with more in the index */
  const move = (more: Tx[], change: Partial<typeof base>) => {
    txs.push(...more)
    newestFirst.unshift(...more)
    Object.assign(now, change)
    return finder.update()
  }
  return { finder, entries, transaction, call, move }
}

const contract = (symbol: string, balance: number, decimals = 18) => ({
  [CALLS.symbol]: text(symbol),
  [CALLS.name]: text(`${symbol} name`),
  [CALLS.decimals]: uint(decimals),
  [CALLS.balanceOf(SAFE)]: uint(balance),
})

describe('TokenFinder', () => {
  beforeAll(() => {
    _RETRY_DELAYS.fill(0)
  })

  it('finds a token that was sent to the Safe, and does not trust it', async () => {
    const { finder } = setup([{ block: 150, logs: [erc20(TOKEN, OTHER, SAFE, 5)] }], {
      [TOKEN]: contract('SPAM', 7, 6),
    })
    await finder.start()

    const { tokens, isLoading, error, checked, total } = finder.getState()
    expect({ isLoading, error, checked, total }).toEqual({ isLoading: false, error: undefined, checked: 1, total: 1 })
    expect(tokens).toEqual([
      {
        address: TOKEN,
        symbol: 'SPAM',
        name: 'SPAM name',
        decimals: 6,
        trust: 'unknown',
        balance: BigInt(7),
        change: BigInt(0),
      },
    ])
    expect(isTrusted(tokens[0])).toBe(false)
  })

  it('does not say that it looked further back than to a gap in the index', async () => {
    const { finder, entries } = setup([], {})
    entries.mockResolvedValue({
      ...{ entries: [], more: false, indexFirst: 100, blocksFirst: 100 },
      gaps: [{ first: 120, last: 140 }],
    } as Awaited<ReturnType<typeof entries>>)
    await finder.start()
    expect(finder.getState()).toMatchObject({ isIndexRead: true, firstBlock: 141, isChangeWhole: true })

    const after = setup([], {})
    after.entries.mockResolvedValue({
      ...{ entries: [], more: false, indexFirst: 100, blocksFirst: 100 },
      gaps: [{ first: 220, last: 240 }],
    } as Awaited<ReturnType<typeof entries>>)
    await after.finder.start()
    expect(after.finder.getState().isChangeWhole).toBe(false)

    const cut = setup([], {})
    cut.entries.mockResolvedValue({
      ...{ entries: [], more: false, indexFirst: 241, blocksFirst: 100 },
      unread: { first: 100, last: 240 },
    } as Awaited<ReturnType<typeof entries>>)
    await cut.finder.start()
    expect(cut.finder.getState().isChangeWhole).toBe(false)
  })

  it('reads the balances of well-known tokens without any transfer', async () => {
    const { finder } = setup([], { [USDC]: { [CALLS.balanceOf(SAFE)]: uint(42) } })
    await finder.start()

    expect(finder.getState().tokens).toMatchObject([
      { symbol: 'USDC', decimals: 6, trust: 'known', balance: BigInt(42) },
    ])
  })

  it('trusts what the Safe moved or approved itself, but not what is emitted around its execution', async () => {
    const approval = log(TOKEN, [id('Approval(address,address,uint256)'), hexZeroPad(SAFE, 32), hexZeroPad(OTHER, 32)])
    const answers = { [TOKEN]: contract('ABC', 1) }
    const getTrust = async (tx: Tx) => {
      const received = { block: 101, logs: [erc20(TOKEN, OTHER, SAFE, 1)] }
      const { finder } = setup([tx, received], answers)
      await finder.start()
      return finder.getState().tokens[0].trust
    }

    const executed = { block: 150, roles: EXECUTED, to: SAFE, logs: [approval, execution] }
    expect(await getTrust({ ...executed, input: execute(TOKEN) })).toBe('used')
    expect(await getTrust({ ...executed, input: execute(NFT, TOKEN) })).toBe('used')
    // Signatures that are not padded, which the contract takes, and another Safe's call inside the data
    const nested = safeInterface.encodeFunctionData('execTransaction', [
      ...[NFT, 0, execute(TOKEN), 0, 0, 0, 0, OTHER, OTHER],
      '0x1234',
    ] as any)
    expect(await getTrust({ ...executed, input: nested.slice(0, -60) })).toBe('unknown')
    expect(await getTrust({ ...executed, input: `${execute(TOKEN).slice(0, -63)}112` })).toBe('used')
    // Emitted by a contract that the Safe did not call itself
    expect(await getTrust({ ...executed, input: execute(NFT) })).toBe('unknown')
    expect(await getTrust({ ...executed, input: execute(TOKEN), to: OTHER })).toBe('unknown')
    // A log that says the Safe sent something, in a transaction of someone else
    expect(await getTrust({ block: 150, logs: [erc20(TOKEN, SAFE, OTHER, 1)] })).toBe('unknown')
  })

  it('warns of a token with the symbol of a well-known one, even if the Safe used it', async () => {
    const { finder } = setup(
      [
        {
          block: 150,
          roles: EXECUTED,
          to: SAFE,
          input: execute(TOKEN),
          logs: [erc20(TOKEN, OTHER, SAFE, 1), execution],
        },
      ],
      { [TOKEN]: contract('usdc', 1) },
    )
    await finder.start()

    expect(finder.getState().tokens[0].trust).toBe('lookalike')
  })

  it.each([
    ['USDC.', 'x', 'lookalike'],
    ['ＵＳＤＣ', 'x', 'lookalike'],
    ['ABC', 'USD Coin', 'lookalike'],
    // With a Cyrillic letter
    ['USD\u0421', 'x', 'unknown'],
    ['USD\u20b5', 'x', 'unknown'],
    // With a Greek iota, which a pattern that ignores case takes for a mark
    ['UN\u0399', 'x', 'unknown'],
    ['un\u03b9', 'x', 'unknown'],
    ['\u00dcSDC', 'x', 'lookalike'],
    ['ABC', 'Caf\u00e9 \u2019n Art 🎨', 'used'],
    ['ABC', 'x', 'used'],
  ])('calls a used token named %s, %s %s', async (symbol, name, trust) => {
    const answers = { ...contract(symbol, 1), [CALLS.name]: text(name) }
    const logs = [erc20(TOKEN, OTHER, SAFE, 1), execution]
    const { finder } = setup([{ block: 150, roles: EXECUTED, to: SAFE, input: execute(TOKEN), logs }], {
      [TOKEN]: answers,
    })
    await finder.start()

    expect(finder.getState().tokens[0].trust).toBe(trust)
  })

  it('adds up the transfers after the state block only', async () => {
    const { finder } = setup(
      [
        { block: BASE + 2, logs: [erc20(TOKEN, SAFE, OTHER, 3)] },
        { block: BASE + 1, logs: [erc20(TOKEN, OTHER, SAFE, 10)] },
        { block: BASE, logs: [erc20(TOKEN, OTHER, SAFE, 100)] },
        { block: BASE + 3, status: 0, logs: [erc20(TOKEN, OTHER, SAFE, 1000)] },
      ],
      { [TOKEN]: contract('ABC', 100) },
    )
    await finder.start()

    const { tokens, isChangeWhole } = finder.getState()
    expect(tokens[0]).toMatchObject({ balance: BigInt(100), change: BigInt(7) })
    expect(isChangeWhole).toBe(true)
  })

  it('knows who has an NFT from the newest transfer, else from the contract', async () => {
    const { finder } = setup(
      [
        { block: 150, logs: [erc721(NFT, OTHER, SAFE, 1), erc721(NFT, OTHER, SAFE, 2), erc721(NFT, OTHER, SAFE, 3)] },
        { block: BASE + 1, logs: [erc721(NFT, OTHER, SAFE, 4)] },
        { block: BASE + 2, logs: [erc721(NFT, SAFE, OTHER, 2)] },
      ],
      {
        [NFT]: {
          ...contract('ART', 0),
          [CALLS.ownerOf(BigInt(1))]: uint(BigInt(SAFE)),
          [CALLS.ownerOf(BigInt(2))]: uint(BigInt(SAFE)),
          [CALLS.ownerOf(BigInt(3))]: uint(BigInt(OTHER)),
        },
      },
    )
    await finder.start()

    const held = finder.getState().nfts.filter((nft) => getAmount(nft) > 0)
    expect(held.map(({ tokenId }) => Number(tokenId)).sort()).toEqual([1, 4])
  })

  it('counts the copies of an ERC-1155 token', async () => {
    const { finder } = setup(
      [
        { block: 150, logs: [erc1155(NFT, OTHER, SAFE, 9, 2)] },
        { block: BASE + 1, logs: [erc1155(NFT, OTHER, SAFE, 9, 3)] },
      ],
      { [NFT]: { [CALLS.balanceOfId(SAFE, BigInt(9))]: uint(2) } },
    )
    await finder.start()

    expect(finder.getState().nfts).toMatchObject([{ tokenId: BigInt(9), type: 'erc1155', name: '', change: BigInt(3) }])
    expect(getAmount(finder.getState().nfts[0])).toBe(BigInt(5))
  })

  it('looks at a limited number of ids of an airdrop, and says so', async () => {
    const logs = Array.from({ length: _MAX_IDS + 5 }, (_, i) => erc721(NFT, OTHER, SAFE, i))
    const { finder, call } = setup([{ block: 150, logs }])
    await finder.start()

    expect(call.mock.calls.filter(([to]) => to === NFT)).toHaveLength(_MAX_IDS)
    expect(finder.getState().cutCollections).toEqual([NFT])

    await finder.setAdded([NFT])
    expect(call.mock.calls.filter(([to]) => to === NFT)).toHaveLength(_MAX_IDS + 5)
    expect(finder.getState()).toMatchObject({ cutCollections: [], isLoading: false })
  })

  it('goes on where it stopped, and begins with what others sent', async () => {
    const own = Array.from({ length: ROUND + 10 }, (_, i) => ({ block: 201 + i, roles: EXECUTED, logs: [] }))
    const { finder, transaction } = setup([...own, { block: 150, logs: [] }])

    await finder.start()
    await finder.start()
    expect(transaction).toHaveBeenCalledTimes(ROUND)
    expect(transaction.mock.calls[0][0].block).toBe(150)
    expect(finder.getState()).toMatchObject({ checked: ROUND, total: ROUND + 11, isChangeWhole: false })

    await finder.findMore()
    expect(finder.getState()).toMatchObject({ checked: ROUND + 11, total: ROUND + 11, isChangeWhole: true })
  })

  it('counts what the node does not have', async () => {
    const { finder, transaction } = setup([
      { block: 150, logs: [] },
      { block: 151, logs: [] },
      { block: 90, state: 'outside', logs: [] },
    ])
    transaction.mockRejectedValueOnce(Object.assign(new Error('no'), { name: 'Missing' }))
    await finder.start()

    expect(finder.getState()).toMatchObject({ checked: 1, total: 1, missing: 2, error: undefined })
  })

  it('goes past a transaction that cannot be read, and tries it again at the end', async () => {
    const txs = Array.from({ length: ROUND + 5 }, (_, i) => ({ block: 101 + i, logs: [] as Log[] }))
    const bad = { block: BASE + 50, logs: [erc20(TOKEN, OTHER, SAFE, 5)] }
    const { finder, transaction } = setup([bad, ...txs], { [TOKEN]: contract('ABC', 7) })
    const read = transaction.getMockImplementation()!
    transaction.mockImplementation(async (place) => {
      if (place.block === bad.block) throw Object.assign(new Error('no'), { name: 'VerifyError' })
      return read(place)
    })
    await finder.start()
    expect(finder.getState()).toMatchObject({ error: undefined, failed: 1, checked: ROUND - 1, isChangeWhole: false })

    transaction.mockImplementation(read)
    await finder.findMore()
    expect(transaction.mock.calls[transaction.mock.calls.length - 1][0].block).toBe(bad.block)
    expect(finder.getState()).toMatchObject({ failed: 0, checked: ROUND + 6, tokens: [{ change: BigInt(5) }] })
    expect(finder.getState().isChangeWhole).toBe(true)
  })

  it('reads on in the index when many transactions failed, and begins with others each time', async () => {
    const txs = Array.from({ length: 400 }, (_, i) => ({ block: 101 + i, logs: [] }))
    const { finder, entries, transaction } = setup(txs)
    const read = transaction.getMockImplementation()!
    // Every second one fails for good
    transaction.mockImplementation(async (place) => {
      if (place.block % 2) throw Object.assign(new Error('no'), { name: 'VerifyError' })
      return read(place)
    })
    for (let round = 0; round < 4; round++) await finder.findMore()

    expect(finder.getState()).toMatchObject({ checked: 200, failed: 200, failure: 'no', isIndexRead: true })
    expect(entries).toHaveBeenCalledTimes(2)

    const getFirst = async () => {
      transaction.mockClear()
      await finder.findMore()
      return transaction.mock.calls[0][0].block
    }
    expect(await getFirst()).not.toBe(await getFirst())
  })

  it('stops when nothing can be read any more', async () => {
    const { finder, transaction, move } = setup(Array.from({ length: 60 }, (_, i) => ({ block: 101 + i, logs: [] })))
    transaction.mockRejectedValue(Object.assign(new Error('no'), { name: 'VerifyError' }))
    await finder.start()

    expect(finder.getState()).toMatchObject({ error: { message: 'no' }, checked: 0, isLoading: false })
    expect(transaction.mock.calls.length).toBeLessThan(20)

    // What came since says nothing about those
    await move([], { block: base.block + 5, blockHash: '0x5' } as Partial<typeof base>)
    expect(finder.getState().error).toMatchObject({ message: 'no' })
  })

  it('looks at more ids of a collection that is added during the last read', async () => {
    const logs = Array.from({ length: _MAX_IDS + 5 }, (_, i) => erc721(NFT, OTHER, SAFE, i))
    const { finder, call } = setup([{ block: 150, logs }])
    const answer = call.getMockImplementation()!
    call.mockImplementation(async (to, data) => {
      if (to === NFT) finder.setAdded([NFT])
      return answer(to, data)
    })
    await finder.start()

    expect(call.mock.calls.filter(([to]) => to === NFT)).toHaveLength(_MAX_IDS + 5)
    expect(finder.getState()).toMatchObject({ cutCollections: [], isLoading: false })
  })

  it('does not take a read that failed for a balance of zero', async () => {
    const answers = { [USDC]: { [CALLS.balanceOf(SAFE)]: uint(42) }, [TOKEN]: contract('ABC', 7) }
    const { finder, call } = setup([{ block: 150, logs: [erc20(TOKEN, OTHER, SAFE, 5)] }], answers)
    const answer = call.getMockImplementation()!
    call.mockImplementation(async (to, data) => {
      if (to === TOKEN) throw new SwarmReadError('chunk not found', -32001)
      return answer(to, data)
    })
    await finder.start()
    // The others are shown all the same
    expect(finder.getState()).toMatchObject({ unread: [TOKEN], tokens: [{ symbol: 'USDC' }], checked: 1 })

    call.mockImplementation(answer)
    await finder.findMore()
    expect(finder.getState()).toMatchObject({ unread: [], tokens: [{ symbol: 'USDC' }, { symbol: 'ABC' }] })
  })

  it('says which contracts gave no usable answer, and asks them once', async () => {
    const [NEW, HALTS, SPAM, NO_DECIMALS, OLD] = [3, 4, 5, 6, 7].map((n) => hexZeroPad(`0x${n}0`, 20))
    const received = [NEW, SPAM].map((token) => erc20(token, OTHER, SAFE, 5))
    const before = [HALTS, NO_DECIMALS, OLD].map((token) => erc20(token, OTHER, SAFE, 5))
    const { [CALLS.decimals]: _, ...noDecimals } = contract('XYZ', 7)
    const { finder, call } = setup(
      [
        { block: BASE + 1, logs: received },
        { block: 150, logs: before },
      ],
      { [NO_DECIMALS]: noDecimals },
    )
    const answer = call.getMockImplementation()!
    call.mockImplementation(async (to, data) => {
      // No code there at the state block. What such a contract sent before is worth nothing by then
      if (to === NEW || to === OLD) return '0x'
      if (to === HALTS) throw new SwarmReadError('invalid opcode', -32000)
      return answer(to, data)
    })
    await finder.start()
    // A contract that reverts has answered
    const { unlisted, unread, tokens } = finder.getState()
    expect(unlisted.map(({ address }) => address).sort()).toEqual([NEW, HALTS, NO_DECIMALS].sort())
    expect({ unread, tokens }).toEqual({ unread: [], tokens: [] })

    const count = call.mock.calls.length
    await finder.findMore()
    expect(call).toHaveBeenCalledTimes(count)
  })

  it('keeps a token whose name cannot be read, and an NFT that is newer than its contract can say', async () => {
    const logs = [erc721(NFT, OTHER, SAFE, 1), erc721(NFT, SAFE, OTHER, 2)]
    const { finder, call } = setup(
      [
        { block: BASE + 1, logs },
        { block: 150, logs: [erc20(TOKEN, OTHER, SAFE, 5)] },
      ],
      { [TOKEN]: contract('ABC', 7) },
    )
    const answer = call.getMockImplementation()!
    const halting = [CALLS.symbol, CALLS.name, CALLS.ownerOf(BigInt(1)), CALLS.ownerOf(BigInt(2))]
    call.mockImplementation(async (to, data) => {
      if (halting.includes(data)) throw new SwarmReadError('invalid opcode', -32000)
      return answer(to, data)
    })
    await finder.start()
    expect(finder.getState()).toMatchObject({
      tokens: [{ address: TOKEN, symbol: '', balance: BigInt(7) }],
      // The second was sent on, so a list of those at the state block has to lose it
      nfts: [
        { tokenId: BigInt(1), balance: BigInt(0), change: BigInt(1) },
        { tokenId: BigInt(2), balance: BigInt(1), change: BigInt(-1) },
      ],
      unlisted: [],
    })
  })

  it('does not call the changes whole when the node lacks a block after the state block', async () => {
    const { finder, transaction } = setup([{ block: BASE + 1, logs: [] }])
    transaction.mockRejectedValueOnce(Object.assign(new Error('no'), { name: 'Missing' }))
    await finder.start()

    expect(finder.getState()).toMatchObject({ missing: 1, isIndexRead: true, isChangeWhole: false })
  })

  it('keeps the decimals of a contract that is an NFT as well', async () => {
    const logs = [erc721(TOKEN, OTHER, SAFE, 1), erc20(TOKEN, OTHER, SAFE, 5), erc721(TOKEN, OTHER, SAFE, 2)]
    const answers = { ...contract('MIX', 7), [CALLS.ownerOf(BigInt(1))]: uint(BigInt(SAFE)) }
    const { finder } = setup([{ block: 150, logs }], { [TOKEN]: answers })
    await finder.start()

    expect(finder.getState().tokens).toMatchObject([{ symbol: 'MIX', decimals: 18 }])
    expect(finder.getState().nfts).toMatchObject([{ symbol: 'MIX', tokenId: BigInt(1) }])
  })

  it('looks at more ids of a contract that the Safe used', async () => {
    const logs = Array.from({ length: _MAX_IDS + 5 }, (_, i) => erc721(NFT, OTHER, SAFE, i))
    const sent = {
      block: 140,
      roles: EXECUTED,
      to: SAFE,
      input: execute(NFT),
      logs: [erc721(NFT, SAFE, OTHER, 0), execution],
    }
    const { finder } = setup([{ block: 150, logs }, sent], {
      [NFT]: { ...contract('ART', 0), [CALLS.ownerOf(BigInt(_MAX_IDS + 4))]: uint(BigInt(SAFE)) },
    })
    await finder.start()

    expect(finder.getState()).toMatchObject({ cutCollections: [], nfts: [{ tokenId: BigInt(_MAX_IDS + 4) }] })
  })
})

describe('TokenFinder with an older snapshot', () => {
  const DAI = KNOWN_TOKENS.find(({ symbol }) => symbol === 'DAI')!.address
  const getAsked = (call: jest.Mock) => new Set(call.mock.calls.map(([to]) => to))

  it('asks for a well-known token only if the Safe had it then or a transaction since names it', async () => {
    const answers = { [USDC]: contract('USDC', 5, 6), [DAI]: contract('DAI', 9) }
    const hadNone = jest.fn(async (token: string) => token !== USDC)
    const { finder, call } = setup([{ block: BASE - 5, logs: [erc20(DAI, OTHER, SAFE, 9)] }], answers, hadNone)
    await finder.start()
    expect(getAsked(call)).toEqual(new Set([USDC, DAI]))
    expect(finder.getState().tokens.map(({ symbol, balance }) => [symbol, balance])).toEqual(
      expect.arrayContaining([
        ['USDC', BigInt(5)],
        ['DAI', BigInt(9)],
      ]),
    )
    // Nor again with the next search
    const asked = hadNone.mock.calls.length
    await finder.findMore()
    expect(hadNone).toHaveBeenCalledTimes(asked)
    expect(getAsked(call).size).toBe(2)
  })

  it.each([
    [160, 'since', true],
    [140, 'before', false],
  ])(
    'offers to ask for all, with a transaction missing at block %d, which is %s then',
    async (block, _, isSinceCut) => {
      const { finder, call } = setup([{ block, logs: [] }], {}, async () => true, [block])
      await finder.start()
      expect(getAsked(call).size).toBe(0)
      expect(finder.getState()).toMatchObject({ unasked: KNOWN_TOKENS.length, isSinceCut })

      await finder.askAll()
      expect(getAsked(call).size).toBe(KNOWN_TOKENS.length)
      expect(finder.getState()).toMatchObject({ unasked: 0, isLoading: false })
    },
  )

  it('asks for WETH that the Safe got by wrapping, which logs no transfer', async () => {
    const WETH = KNOWN_TOKENS.find(({ symbol }) => symbol === 'WETH')!.address
    const deposit = log(WETH, [id('Deposit(address,uint256)'), hexZeroPad(SAFE, 32)], uint(7))
    const answers = { [WETH]: contract('WETH', 7) }
    const { finder, call } = setup([{ block: BASE - 5, logs: [deposit] }], answers, async () => true)
    await finder.start()
    expect(getAsked(call)).toEqual(new Set([WETH]))
    expect(finder.getState().tokens).toMatchObject([{ symbol: 'WETH', balance: BigInt(7), change: BigInt(0) }])
  })

  it('asks for a token with an event of its own that names the Safe', async () => {
    const deposit = log(USDC, [id('Deposit(address,uint256)'), hexZeroPad(SAFE, 32)], uint(7))
    const unlisted = log(TOKEN, [id('Deposit(address,uint256)'), hexZeroPad(SAFE, 32)], uint(7))
    const ofOther = log(DAI, [id('Deposit(address,uint256)'), hexZeroPad(OTHER, 32)], uint(7))
    const { finder, call } = setup(
      [{ block: BASE - 5, logs: [deposit, unlisted, ofOther] }],
      { [USDC]: contract('USDC', 7) },
      async () => true,
    )
    await finder.start()
    expect(getAsked(call)).toEqual(new Set([USDC]))
    expect(finder.getState().tokens).toMatchObject([{ symbol: 'USDC', balance: BigInt(7) }])
    // For the user's token list
    expect(finder.getState().named).toEqual([USDC, TOKEN])
  })

  it('leaves it to the snapshot what came of a transaction before it', async () => {
    const deposit = log(DAI, [id('Deposit(address,uint256)'), hexZeroPad(SAFE, 32)], uint(7))
    const { finder, call } = setup([{ block: 140, logs: [deposit, erc20(USDC, OTHER, SAFE, 9)] }], {}, async () => true)
    await finder.start()
    expect(getAsked(call).size).toBe(0)
    expect(finder.getState().named).toEqual([])
  })

  it('counts the MKR that was exchanged, of which MKR logs no transfer', async () => {
    const MKR = KNOWN_TOKENS.find(({ symbol }) => symbol === 'MKR')!.address
    const burn = log(MKR, [id('Burn(address,uint256)'), hexZeroPad(SAFE, 32)], uint(10))
    const { finder } = setup([{ block: BASE + 5, logs: [burn] }], { [MKR]: contract('MKR', 10) })
    await finder.start()
    expect(finder.getState().tokens).toMatchObject([{ symbol: 'MKR', balance: BigInt(10), change: BigInt(-10) }])
  })

  it('counts wrapped and unwrapped ETH among the changes after the state block', async () => {
    const WETH = KNOWN_TOKENS.find(({ symbol }) => symbol === 'WETH')!.address
    const wrap = (event: string, token: string, value: number, owner = SAFE) =>
      log(token, [id(`${event}(address,uint256)`), hexZeroPad(owner, 32)], uint(value))
    const logs = [
      wrap('Deposit', WETH, 9),
      erc20(WETH, SAFE, OTHER, 4),
      wrap('Withdrawal', WETH, 2),
      wrap('Deposit', WETH, 50, OTHER),
      // Anyone can write a contract with that event
      wrap('Deposit', TOKEN, 50),
    ]
    const { finder, move } = setup([{ block: BASE + 5, logs }], { [WETH]: contract('WETH', 1) }, async () => true)
    await finder.start()
    expect(finder.getState()).toMatchObject({ isChangeWhole: true, named: [] })
    expect(finder.getState().tokens).toMatchObject([{ symbol: 'WETH', balance: BigInt(1), change: BigInt(3) }])

    await move([], { block: BASE + 6, blockHash: '0x6' })
    expect(finder.getState().named).toHaveLength(1)
  })

  it('asks for all where the snapshot does not tell', async () => {
    const { finder, call } = setup([], {}, async () => false)
    await finder.start()
    expect(getAsked(call).size).toBe(KNOWN_TOKENS.length)
  })
})

describe('decodeText', () => {
  it('reads a string and a bytes32', () => {
    expect(decodeText(text('Dai Stablecoin'))).toBe('Dai Stablecoin')
    expect(decodeText(`0x${'4d4b52'.padEnd(64, '0')}`)).toBe('MKR')
  })

  it('refuses text that is long, or not what it looks like', () => {
    expect(decodeText(text('a'.repeat(65)))).toBeUndefined()
    expect(decodeText(text('USD​C'))).toBeUndefined()
    expect(decodeText(text('‮CDSU'))).toBeUndefined()
    expect(decodeText('0x')).toBeUndefined()
  })
})

describe('readOwnedIds', () => {
  it('reads the ids of a contract that lists them, and none of another', async () => {
    const listed: Record<string, string> = {
      [CALLS.balanceOf(SAFE)]: uint(2),
      [CALLS.tokenOfOwnerByIndex(SAFE, 0)]: uint(11),
      [CALLS.tokenOfOwnerByIndex(SAFE, 1)]: uint(12),
    }
    const slowFirst = async (_: string, data: string) => {
      if (data === CALLS.tokenOfOwnerByIndex(SAFE, 0)) await new Promise((resolve) => setTimeout(resolve, 5))
      return listed[data]
    }
    expect(await readOwnedIds(slowFirst, NFT, SAFE)).toEqual([BigInt(11), BigInt(12)])

    const reverts = async () => Promise.reject(new SwarmReadError('execution reverted', 3))
    expect(await readOwnedIds(reverts, NFT, SAFE)).toEqual([])

    // The others are read all the same
    const halts = async (to: string, data: string) => {
      if (data === CALLS.tokenOfOwnerByIndex(SAFE, 0)) throw new SwarmReadError('out of gas', -32000)
      return listed[data]
    }
    expect(await readOwnedIds(halts, NFT, SAFE)).toEqual([BigInt(12)])
  })

  it('goes on to a newer block, with the balances there and the transactions since', async () => {
    const answers: Record<string, Record<string, string>> = { [TOKEN]: contract('ONE', 7) }
    const { finder, move, transaction } = setup(
      [{ block: base.block + 1, logs: [erc20(TOKEN, OTHER, SAFE, 5)] }],
      answers,
    )
    await finder.update()
    expect(transaction).not.toHaveBeenCalled()
    await finder.start()
    expect(finder.getState().tokens).toMatchObject([{ balance: BigInt(7), change: BigInt(5) }])

    answers[TOKEN] = contract('ONE', 20)
    const SECOND = `0x${'5e'.repeat(20)}`
    answers[SECOND] = contract('TWO', 3)
    const block = base.block + 50
    await move([{ block: base.block + 10, logs: [erc20(SECOND, OTHER, SAFE, 3)] }], {
      ...{ block, blockHash: '0x50', lastBlock: base.block + 20 },
    })
    // What is in the balance by now is no change to it
    expect(finder.getState().tokens).toMatchObject([
      { symbol: 'ONE', balance: BigInt(20), change: BigInt(0) },
      { symbol: 'TWO', balance: BigInt(3), change: BigInt(0) },
    ])
    expect(finder.getState()).toMatchObject({ checked: 2, total: 2, isLoading: false, isChangeWhole: true })
    expect(transaction).toHaveBeenCalledTimes(2)
  })

  it('counts from the block that the balances are of when the search starts, not from when the app was opened', async () => {
    const { finder, move } = setup([], { [TOKEN]: contract('ONE', 7) })
    const block = base.block + 50
    await move([{ block: base.block + 10, logs: [erc20(TOKEN, OTHER, SAFE, 5)] }], {
      ...{ block, blockHash: '0x50', lastBlock: base.block + 20 },
    })
    await finder.start()
    expect(finder.getState().tokens).toMatchObject([{ balance: BigInt(7), change: BigInt(0) }])
  })

  it('goes on counting what came after a balance that could not be read again', async () => {
    const older: Record<string, number> = {}
    const { finder, move } = setup(
      [{ block: base.block + 10, logs: [erc20(TOKEN, OTHER, SAFE, 5)] }],
      { [TOKEN]: contract('ONE', 7) },
      undefined,
      [],
      (token) => older[token] ?? Infinity,
    )
    await finder.start()
    expect(finder.getState().tokens).toMatchObject([{ balance: BigInt(7), change: BigInt(5) }])
    older[TOKEN] = base.block
    const block = base.block + 50
    await move([{ block: base.block + 20, logs: [erc20(TOKEN, OTHER, SAFE, 1)] }], {
      ...{ block, blockHash: '0x50', lastBlock: base.block + 30 },
    })
    expect(finder.getState().tokens).toMatchObject([{ balance: BigInt(7), change: BigInt(6) }])
  })
})
