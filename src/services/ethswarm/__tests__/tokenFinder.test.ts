import { defaultAbiCoder, hexZeroPad, id } from 'ethers/lib/utils'
import type { SwarmEntry, SwarmTransaction } from '../client'
import { EXECUTION_SUCCESS } from '../history'
import { KNOWN_TOKENS } from '../knownTokens'
import { SwarmReadError } from '../reader'
import { CALLS, decodeText } from '../tokenCalls'
import { getAmount, isTrusted, MAX_IDS, readOwnedIds, RETRY_DELAYS, ROUND, TokenFinder } from '../tokenFinder'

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

type Tx = { block: number; logs: Log[]; to?: string; roles?: number; status?: number; state?: SwarmEntry['state'] }

/** `answers`: by contract and calldata. A contract without the answer reverts, and all others have a balance of 0 */
const setup = (txs: Tx[], answers: Record<string, Record<string, string>> = {}) => {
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
    const { logs, to = TOKEN, status = 1 } = txs.find((tx) => tx.block === block)!
    return {
      header: { number: block, timestamp: block },
      tx: {
        hash: uint(block),
        from: OTHER,
        to,
        value: BigInt(0),
        input: '0x',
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
  const finder = new TokenFinder({ base, history: { entries, transaction, reach: jest.fn() }, call }, SAFE)
  return { finder, entries, transaction, call }
}

const contract = (symbol: string, balance: number, decimals = 18) => ({
  [CALLS.symbol]: text(symbol),
  [CALLS.name]: text(`${symbol} name`),
  [CALLS.decimals]: uint(decimals),
  [CALLS.balanceOf(SAFE)]: uint(balance),
})

describe('TokenFinder', () => {
  beforeAll(() => {
    RETRY_DELAYS.fill(0)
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

    expect(await getTrust({ block: 150, roles: EXECUTED, to: SAFE, logs: [approval, execution] })).toBe('used')
    expect(await getTrust({ block: 150, roles: EXECUTED, to: OTHER, logs: [approval, execution] })).toBe('unknown')
    // A log that says the Safe sent something, in a transaction of someone else
    expect(await getTrust({ block: 150, logs: [erc20(TOKEN, SAFE, OTHER, 1)] })).toBe('unknown')
  })

  it('warns of a token with the symbol of a well-known one, even if the Safe used it', async () => {
    const { finder } = setup(
      [{ block: 150, roles: EXECUTED, to: SAFE, logs: [erc20(TOKEN, OTHER, SAFE, 1), execution] }],
      { [TOKEN]: contract('usdc', 1) },
    )
    await finder.start()

    expect(finder.getState().tokens[0].trust).toBe('lookalike')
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
    const logs = Array.from({ length: MAX_IDS + 5 }, (_, i) => erc721(NFT, OTHER, SAFE, i))
    const { finder, call } = setup([{ block: 150, logs }])
    await finder.start()

    expect(call.mock.calls.filter(([to]) => to === NFT)).toHaveLength(MAX_IDS)
    expect(finder.getState().cutCollections).toEqual([NFT])

    await finder.setAdded([NFT])
    expect(call.mock.calls.filter(([to]) => to === NFT)).toHaveLength(MAX_IDS + 5)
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

  it('stops at a read that fails, and carries on from there', async () => {
    const { finder, transaction } = setup([{ block: 150, logs: [erc20(TOKEN, OTHER, SAFE, 5)] }], {
      [TOKEN]: contract('ABC', 7),
    })
    const failure = new Error('timeout')
    transaction.mockRejectedValueOnce(failure).mockRejectedValueOnce(failure).mockRejectedValueOnce(failure)
    await finder.start()
    expect(finder.getState()).toMatchObject({ error: failure, checked: 0, tokens: [] })

    await finder.findMore()
    expect(finder.getState()).toMatchObject({ error: undefined, checked: 1, tokens: [{ symbol: 'ABC' }] })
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
    const logs = Array.from({ length: MAX_IDS + 5 }, (_, i) => erc721(NFT, OTHER, SAFE, i))
    const sent = { block: 140, roles: EXECUTED, to: SAFE, logs: [erc721(NFT, SAFE, OTHER, 0), execution] }
    const { finder } = setup([{ block: 150, logs }, sent], {
      [NFT]: { ...contract('ART', 0), [CALLS.ownerOf(BigInt(MAX_IDS + 4))]: uint(BigInt(SAFE)) },
    })
    await finder.start()

    expect(finder.getState()).toMatchObject({ cutCollections: [], nfts: [{ tokenId: BigInt(MAX_IDS + 4) }] })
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
  })
})
