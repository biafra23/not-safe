import { constants, Wallet } from 'ethers'
import { defaultAbiCoder, getAddress, hexConcat, hexZeroPad, joinSignature } from 'ethers/lib/utils'
import { Safe__factory } from '@/types/contracts/factories/@safe-global/safe-deployments/dist/assets/v1.4.1'
import { ROLE } from '../activity'
import type { SwarmBase, SwarmEntry, SwarmHistorySource, SwarmPlace, SwarmReach, SwarmTransaction } from '../client'
import { EXECUTION_FAILURE, EXECUTION_SUCCESS, hashSafeTx, SAFE_RECEIVED } from '../history'
import { HeadHistory, type HeadRead, type HeadResult } from '../headHistory'
import { getNextNonce, type HistoryItem, HistoryLoader } from '../historyLoader'

const SAFE = getAddress('0x0da0c3e52c977ed3cbc641ff02dd271c3ed55afe')
const safe = { address: SAFE, version: '1.4.1', chainId: '1' }
const iface = Safe__factory.createInterface()

/** The transaction in `block`: the Safe's execution with this nonce */
const execution = (block: number, nonce: number, isSuccess = true, sign = (_: string) => '0x'): SwarmTransaction => {
  const args = [
    ...[hexZeroPad('0x99', 20), nonce, '0x', 0, 0, 0, 0],
    ...[constants.AddressZero, constants.AddressZero],
  ] as const
  const [to, value, data, operation, safeTxGas, baseGas, gasPrice, gasToken, refundReceiver] = args as any
  const tx = { to, value, data, operation, safeTxGas, baseGas, gasPrice, gasToken, refundReceiver, nonce }
  return {
    header: { number: block, hash: `0x${block}`, timestamp: block * 12 },
    tx: {
      hash: hexZeroPad(`0x${block.toString(16)}`, 32),
      from: hexZeroPad('0x77', 20),
      to: SAFE,
      value: BigInt(0),
      input: iface.encodeFunctionData('execTransaction', [...args, sign(hashSafeTx(safe, tx))] as any),
      status: 1,
      logs: [
        {
          index: 0,
          address: SAFE,
          topics: [isSuccess ? EXECUTION_SUCCESS : EXECUTION_FAILURE, hashSafeTx(safe, tx)],
          data: defaultAbiCoder.encode(['uint256'], [0]),
        },
      ],
    },
  }
}

const missing = () => Object.assign(new Error('not here'), { name: 'Missing' })

const setup = (
  transactions: Record<number, SwarmTransaction | (() => Promise<SwarmTransaction>)>,
  { base = 1000, nonce = 0, reachFirst = 0, lastBlock = 10_000 } = {},
) => {
  const blocks = Object.keys(transactions).map(Number).reverse()
  const source = {
    entries: jest.fn(async (_: string, before: SwarmPlace | null, limit: number) => {
      const left = blocks.filter((block) => !before || block < before.block)
      const entries: SwarmEntry[] = left
        .slice(0, limit)
        .map((block) => ({ block, slot: 1, roles: ROLE.EMITTER, state: 'claim' }))
      return { entries, more: left.length > limit, indexFirst: 5, blocksFirst: 5 }
    }),
    transaction: jest.fn(async ({ block }: SwarmPlace) => {
      const transaction = transactions[block]
      return typeof transaction === 'function' ? transaction() : transaction
    }),
    reach: jest.fn(
      async (): Promise<SwarmReach> => ({
        blocks: [{ first: reachFirst, last: null }],
        index: [{ first: 5, last: null }],
      }),
    ),
  }
  const getNonce = jest.fn(async () => nonce)
  const state = { block: base, blockHash: `0x${base}`, lastBlock, lastBlockHash: '0xend' } as SwarmBase
  const loader = new HistoryLoader(source as SwarmHistorySource, () => ({ ...state }), { ...safe, getNonce })
  /** Goes to a newer block, with more in the index */
  const move = (more: typeof transactions, change: { nonce: number; block: number; lastBlock: number }) => {
    blocks.unshift(...Object.keys(more).map(Number).reverse())
    Object.assign(transactions, more)
    Object.assign(state, { block: change.block, lastBlock: change.lastBlock })
    getNonce.mockResolvedValue(change.nonce)
    return loader.update()
  }
  return { loader, source, getNonce, move, state }
}

const nonces = (loader: HistoryLoader) =>
  loader.getState().items.map((item) => (item.kind === 'execution' ? item.call?.safeTx?.nonce : undefined))

const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i)

describe('HistoryLoader', () => {
  it('loads page by page, newest first, and reads nothing twice', async () => {
    const { loader, source, getNonce } = setup(
      Object.fromEntries(range(0, 50).map((nonce) => [100 + nonce, execution(100 + nonce, nonce)])),
      { nonce: 50 },
    )
    await loader.loadMore()
    expect(nonces(loader)).toEqual(range(30, 50).reverse())
    expect(loader.getState()).toMatchObject({ hasMore: true, fromBlock: 130, fromTime: 1560, olderCount: 30 })

    await Promise.all([loader.loadMore(), loader.loadMore()])
    expect(loader.getState().items).toHaveLength(40)
    await loader.loadMore()
    expect(nonces(loader)).toEqual(range(0, 50).reverse())
    expect(loader.getState()).toMatchObject({ hasMore: false, isLoading: false, fromBlock: 5, olderCount: 0 })
    // Not that of the oldest transaction, which is of another block
    expect(loader.getState().fromTime).toBeUndefined()

    await loader.loadMore()
    expect(source.transaction).toHaveBeenCalledTimes(50)
    expect(source.entries).toHaveBeenCalledTimes(1)
    expect(getNonce).toHaveBeenCalledTimes(1)
  })

  it('adds items in order, whichever arrives first', async () => {
    let arrive = () => {}
    const slow = new Promise<void>((resolve) => (arrive = resolve))
    const { loader } = setup(
      {
        10: execution(10, 0),
        11: execution(11, 1),
        12: () => slow.then(() => execution(12, 2)),
        13: execution(13, 3),
      },
      { nonce: 4 },
    )
    const loading = loader.loadMore()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(nonces(loader)).toEqual([3])
    arrive()
    await loading
    expect(nonces(loader)).toEqual([3, 2, 1, 0])
  })

  it('counts nonces over failed executions, and finds those after the state block by their hash', async () => {
    const transactions = {
      10: execution(10, 5),
      20: execution(20, 6, false),
      30: execution(30, 9),
      40: execution(40, 10),
    }
    const { loader } = setup(transactions, { base: 25, nonce: 7 })
    await loader.loadMore()
    expect(nonces(loader)).toEqual([10, 9, 6, 5])
    // Nonces 7 and 8 were used too, by executions the index does not have
    expect(loader.getState()).toMatchObject({ newerCount: 4, olderCount: 5 })
  })

  it('knows how many executions are older when it finds none', async () => {
    const { loader } = setup({}, { nonce: 7 })
    await loader.loadMore()
    expect(loader.getState()).toMatchObject({ items: [], hasMore: false, olderCount: 7 })
  })

  it('lists what the node does not have, and does not ask for what is out of its reach', async () => {
    const { loader, source } = setup(
      { 10: missing, 11: missing, 50: () => Promise.reject(missing()), 60: execution(60, 3) } as any,
      { nonce: 4, reachFirst: 40 },
    )
    await loader.loadMore()
    const { missing: places, error, hasMore, items } = loader.getState()
    expect(places.map(({ block, mayAppear }) => [block, mayAppear])).toEqual([
      [50, true],
      // The app knows a source of these too, which the node may get later
      [11, true],
      [10, true],
    ])
    expect(error).toBeUndefined()
    expect(hasMore).toBe(false)
    expect(items).toHaveLength(1)
    expect(loader.getState()).toMatchObject({ fromBlock: 51, fromTime: undefined })
    // Block 50 twice
    expect(source.transaction).toHaveBeenCalledTimes(3)
  })

  it('starts where the blocks on the node have no gap', async () => {
    const { loader, source } = setup({ 60: execution(60, 3) }, { nonce: 4 })
    const ranges = [
      { first: 50, last: null },
      { first: 30, last: 49 },
      { first: 6, last: 20 },
    ]
    source.reach.mockResolvedValue({ blocks: ranges, index: [{ first: 5, last: null }] })
    await loader.loadMore()
    expect(loader.getState()).toMatchObject({ hasMore: false, fromBlock: 30 })
  })

  it('reads what the index named before the index fails', async () => {
    const { loader, source } = setup({ 10: execution(10, 0), 11: execution(11, 1) }, { nonce: 2 })
    const page = await source.entries(SAFE, null, 10)
    source.entries.mockResolvedValueOnce({ ...page, more: true }).mockRejectedValue(missing())
    await loader.loadMore()
    expect(nonces(loader)).toEqual([1, 0])
    expect(loader.getState()).toMatchObject({ hasMore: true, error: { name: 'Missing' } })
  })

  it('goes on after an error where it stopped', async () => {
    let isBroken = true
    const verifyError = Object.assign(new Error('does not verify'), { name: 'VerifyError' })
    const { loader } = setup(
      {
        10: execution(10, 0),
        11: () => (isBroken ? Promise.reject(verifyError) : Promise.resolve(execution(11, 1))),
        12: execution(12, 2),
      },
      { nonce: 3 },
    )
    await loader.loadMore()
    expect(loader.getState()).toMatchObject({ isLoading: false, hasMore: true, error: verifyError })
    expect(nonces(loader)).toEqual([2])

    isBroken = false
    await loader.loadMore()
    expect(loader.getState()).toMatchObject({ hasMore: false, error: undefined })
    expect(nonces(loader)).toEqual([2, 1, 0])
  })

  it('reads again what was missing, and puts it in its place', async () => {
    let isThere = false
    const { loader, source } = setup(
      {
        10: execution(10, 0),
        11: () => (isThere ? Promise.resolve(execution(11, 1)) : Promise.reject(missing())),
        12: execution(12, 2),
      },
      { nonce: 3 },
    )
    await loader.loadMore()
    expect(nonces(loader)).toEqual([2, 0])
    expect(loader.getState()).toMatchObject({ hasMore: false, error: undefined, missing: [{ block: 11 }] })

    isThere = true
    source.transaction.mockClear()
    // The blocks it knows the node to have are read even if the node cannot be asked for others
    source.reach.mockRejectedValueOnce(Object.assign(new Error('bad'), { name: 'VerifyError' }))
    await loader.loadMissing()
    // Nothing is missing any more, so that this failed does not matter
    expect(loader.getState().error).toBeUndefined()
    expect(nonces(loader)).toEqual([2, 1, 0])
    expect(loader.getState()).toMatchObject({ missing: [], isLoading: false, fromBlock: 5, olderCount: 0 })
    expect(source.transaction).toHaveBeenCalledTimes(1)
  })

  it('takes no block for missing when nothing can be read', async () => {
    const { loader, source } = setup({ 10: execution(10, 0), 11: execution(11, 1) }, { nonce: 2 })
    const page = await source.entries(SAFE, null, 10)
    source.entries.mockResolvedValueOnce(page).mockRejectedValue(missing())
    source.transaction.mockRejectedValue(missing())
    await loader.loadMore()
    expect(loader.getState()).toMatchObject({ hasMore: true, missing: [], items: [], error: { name: 'Missing' } })
  })

  it('does not take the end of a part of the index for the start of the history', async () => {
    const { loader, source } = setup({ 60: execution(60, 1) }, { nonce: 2 })
    const index = [
      { first: 50, last: null },
      { first: 5, last: 49 },
    ]
    source.reach.mockResolvedValue({ blocks: [{ first: 5, last: null }], index })
    const page = await source.entries(SAFE, null, 10)
    source.entries
      .mockResolvedValueOnce({ ...page, indexFirst: 50 })
      .mockResolvedValueOnce({ ...page, entries: [], indexFirst: 50 })
    await loader.loadMore()
    expect(nonces(loader)).toEqual([1])
    expect(loader.getState().hasMore).toBe(true)
    expect(loader.getState().error?.message).toContain('older part of the address index')

    source.entries.mockResolvedValueOnce({ ...page, entries: [] })
    await loader.loadMore()
    expect(loader.getState()).toMatchObject({ hasMore: false, fromBlock: 5, error: undefined })
  })

  it('counts executions after the state block that came after the first one with a nonce', async () => {
    const unproved = (block: number, nonce: number) => {
      const transaction = execution(block, nonce)
      return { ...transaction, tx: { ...transaction.tx, input: '0x' } }
    }
    const { loader } = setup(
      { 30: execution(30, 10), 40: unproved(40, 11), 50: unproved(50, 12) },
      { base: 25, nonce: 10 },
    )
    await loader.loadMore()
    expect(nonces(loader)).toEqual([10, undefined, undefined].reverse())
    expect(loader.getState().newerCount).toBe(3)
  })

  describe('with signatures', () => {
    const wallet = new Wallet(hexZeroPad('0x01', 32))
    const sign = (hash: string) => joinSignature(wallet._signingKey().signDigest(hash))
    const loadCall = async (change: (tx: SwarmTransaction['tx']) => Partial<SwarmTransaction['tx']>) => {
      const transaction = execution(10, 0, true, sign)
      const tx = { ...transaction.tx, ...change(transaction.tx) }
      const { loader } = setup({ 10: { ...transaction, tx } }, { nonce: 1 })
      await loader.loadMore()
      const [item] = loader.getState().items
      return item.kind === 'execution' ? item.call : undefined
    }

    it('names who confirmed a direct call', async () => {
      const call = await loadCall(() => ({}))
      expect(call?.confirmations).toMatchObject([{ signer: wallet.address }])
    })

    it('proves a call inside other data, but not who confirmed it', async () => {
      const inside = ({ input }: { input: string }) => ({ input: hexConcat(['0x12345678', input]) })
      for (const change of [inside, () => ({ to: hexZeroPad('0x88', 20) })]) {
        const call = await loadCall(change)
        expect(call?.safeTx?.nonce).toBe(0)
        expect(call?.confirmations).toBeUndefined()
      }
    })
  })

  it('finds a late nonce behind calls of other Safes', async () => {
    const transaction = execution(10, 9_000)
    const others = Array.from({ length: 2 }, (_, i) => execution(10, i).tx.input)
    const foreign = { ...transaction, tx: { ...transaction.tx, input: hexConcat([...others, transaction.tx.input]) } }
    const { loader } = setup({ 10: foreign }, { base: 5 })
    await loader.loadMore()
    expect(nonces(loader)).toEqual([9_000])
  })

  it('counts the nonce of a failed execution as used', () => {
    const item = (nonce: number | undefined, isSuccess: boolean) =>
      ({ kind: 'execution', isSuccess, call: { safeTx: nonce === undefined ? undefined : { nonce } } } as HistoryItem)
    expect(getNextNonce([], 12)).toBe(12)
    expect(getNextNonce([item(undefined, true), item(13, false), item(12, true)], 12)).toBe(14)
    expect(getNextNonce([item(3, true)], 12)).toBe(12)
  })

  it('goes on past what was received until it knows which nonces are used', async () => {
    const nothing = (block: number): SwarmTransaction => {
      const { header, tx } = execution(block, 0)
      const topics = [SAFE_RECEIVED, hexZeroPad('0x99', 32)]
      return { header, tx: { ...tx, input: '0x', logs: [{ ...tx.logs[0], topics }] } }
    }
    const received = Object.fromEntries(range(20, 60).map((block) => [block, nothing(block)]))
    const { loader } = setup({ 5: execution(5, 2), 10: execution(10, 3), ...received }, { base: 6, nonce: 3 })
    await loader.loadMore()
    expect(loader.knowsUsedNonces()).toBe(true)
    expect(nonces(loader)).toContain(3)
  })

  it('names what it cannot read, page by page, and reads it once the block is there', async () => {
    const gone = missing()
    let isThere = false
    const block = (n: number, nonce: number) => () =>
      isThere ? Promise.resolve(execution(n, nonce)) : Promise.reject(gone)
    const older = Object.fromEntries(range(100, 700).map((n) => [n, block(n, n - 100)]))
    const { loader, source } = setup({ ...older, 900: execution(900, 600) }, { nonce: 601, reachFirst: 800 })
    await loader.loadMore()

    const { items, missing: places, hasMore } = loader.getState()
    expect(items).toHaveLength(1)
    expect(places).toHaveLength(19)
    expect(places[0]).toEqual({ block: 699, slot: 1, roles: ROLE.EMITTER, mayAppear: true })
    expect(hasMore).toBe(true)
    // Not all of the index, and none of the blocks that the node does not have
    expect(source.entries).toHaveBeenCalledTimes(1)
    expect(source.transaction).toHaveBeenCalledTimes(1)

    isThere = true
    source.reach.mockResolvedValue({ blocks: [{ first: 50, last: null }], index: [{ first: 5, last: null }] })
    // What the node has by now is asked anew, and that this failed is no silent end
    source.reach.mockRejectedValueOnce(Object.assign(new Error('bad'), { name: 'VerifyError' }))
    await loader.loadMissing()
    expect(loader.getState()).toMatchObject({ error: { message: 'bad' }, isLoading: false })
    expect(loader.getState().missing).toHaveLength(19)
    expect(source.reach).toHaveBeenLastCalledWith(true)
    await loader.loadMissing()
    expect(loader.getState().missing).toHaveLength(0)
    expect(nonces(loader)).toEqual(range(581, 601).reverse())
  })

  it('does not say where the history starts before it knows what the node has', async () => {
    const { loader, source } = setup({ 900: execution(900, 0) }, { nonce: 1 })
    let answer = () => {}
    source.reach.mockReturnValue(
      new Promise((resolve) => {
        answer = () => resolve({ blocks: [{ first: 800, last: null }], index: [{ first: 5, last: null }] })
      }),
    )
    const loading = loader.loadMore()
    await new Promise((resolve) => setTimeout(resolve, 20))
    // It shows what it has meanwhile
    expect(loader.getState()).toMatchObject({ hasMore: true, items: [{ block: 900 }] })
    answer()
    await loading
    expect(loader.getState()).toMatchObject({ hasMore: false, fromBlock: 800, indexFirst: 5 })
  })

  it('corrects where the history starts when the node says later what it has', async () => {
    const entries = [900, ...range(1, 60).reverse()].map((block) => ({
      ...{ block, slot: 1, roles: ROLE.TOPIC },
      state: block < 700 ? ('outside' as const) : ('claim' as const),
    }))
    const { loader, source } = setup({ 900: execution(900, 0) }, { nonce: 1 })
    source.entries.mockResolvedValue({ entries, more: true, indexFirst: 0, blocksFirst: 700 })
    let answer = () => {}
    source.reach.mockReturnValue(
      new Promise((resolve) => {
        answer = () => resolve({ blocks: [{ first: 800, last: null }], index: [{ first: 0, last: null }] })
      }),
    )
    await loader.loadMore()
    expect(loader.getState()).toMatchObject({ hasMore: true, fromBlock: 700 })
    answer()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(loader.getState()).toMatchObject({ hasMore: true, fromBlock: 800, isLoading: false })
  })

  it('does not say that nothing is missing where the index has a gap', async () => {
    const { loader, source } = setup({ 300: execution(300, 0), 900: execution(900, 1) }, { nonce: 2 })
    const { entries } = source
    const page = await entries('', null, 10)
    source.entries.mockResolvedValue({ ...page, gaps: [{ first: 400, last: 600 }] } as typeof page)
    await loader.loadMore()
    expect(loader.getState()).toMatchObject({ hasMore: false, fromBlock: 601, gaps: [{ first: 400, last: 600 }] })
    expect(loader.getState().items).toHaveLength(2)
  })

  it('keeps which older blocks the node returned no index of, until it does', async () => {
    const { loader, source } = setup({ 900: execution(900, 0) }, { nonce: 1 })
    const page = await source.entries('', null, 10)
    const unread = { first: 0, last: 799 }
    source.entries.mockResolvedValueOnce({ ...page, more: false, indexFirst: 800, unread } as typeof page)
    source.reach.mockResolvedValue({ blocks: [{ first: 0, last: null }], index: [{ first: 800, last: null }] })
    await loader.loadMore()
    expect(loader.getState()).toMatchObject({ hasMore: false, unread, fromBlock: 800 })
  })

  it('does not end the history without knowing what the node has', async () => {
    const { loader, source } = setup({ 900: execution(900, 0) }, { nonce: 1 })
    source.reach.mockRejectedValue(new Error('timeout'))
    jest.useFakeTimers()
    const loading = loader.loadMore()
    await jest.advanceTimersByTimeAsync(60_000)
    await loading
    jest.useRealTimers()
    expect(loader.getState()).toMatchObject({ hasMore: true, error: new Error('timeout'), items: [{ block: 900 }] })

    source.reach.mockResolvedValue({ blocks: [{ first: 800, last: null }], index: [{ first: 5, last: null }] })
    await loader.loadMore()
    expect(loader.getState()).toMatchObject({ hasMore: false, error: undefined, fromBlock: 800 })
  })

  it('tries the blocks of which the node did not say whether it has them', async () => {
    const { loader, source } = setup({ 60: execution(60, 0), 900: execution(900, 1) }, { nonce: 2 })
    const unsure = [{ first: 50, last: 100 }]
    source.reach.mockResolvedValue({
      ...{ blocks: [{ first: 800, last: null }], index: [{ first: 5, last: null }] },
      unsure,
    })
    await loader.loadMore()
    expect(nonces(loader)).toEqual([1, 0])
    // It does not promise that there is no gap
    expect(loader.getState()).toMatchObject({ hasMore: false, fromBlock: 800, missing: [] })
  })

  it('has a row for each entry in one block that no source has, and offers no other try', async () => {
    const { loader, source } = setup({ 900: execution(900, 0) }, { nonce: 1 })
    const outside = [3, 1].map((slot) => ({ block: 40, slot, roles: ROLE.TOPIC, state: 'outside' as const }))
    source.entries.mockResolvedValueOnce({ entries: outside, more: false, indexFirst: 0, blocksFirst: 800 })
    await loader.loadMore()
    expect(loader.getState()).toMatchObject({
      ...{ items: [], hasMore: false, indexFirst: 0, newerCount: 0 },
      missing: outside.map(({ block, slot, roles }) => ({ block, slot, roles, mayAppear: false })),
    })
    await loader.loadMissing()
    expect(source.transaction).not.toHaveBeenCalled()
  })

  it('goes on after an event without the standard form, and counts it', async () => {
    const odd = execution(20, 1)
    odd.tx.logs[0] = { ...odd.tx.logs[0], topics: odd.tx.logs[0].topics.slice(0, 1), data: '0x' }
    const { loader } = setup({ 10: execution(10, 0), 20: odd }, { nonce: 2 })
    await loader.loadMore()
    expect(loader.getState()).toMatchObject({ hasMore: false, error: undefined, unreadableCount: 1 })
    expect(loader.getState().items).toHaveLength(1)
    await loader.loadMissing()
    expect(loader.getState().unreadableCount).toBe(1)
  })

  it('keeps the number of older executions when missing blocks are read again', async () => {
    const { loader, source } = setup({ 910: execution(910, 30) }, { nonce: 31 })
    source.transaction.mockRejectedValueOnce(missing()).mockRejectedValueOnce(missing())
    jest.useFakeTimers()
    const loading = loader.loadMore()
    await jest.advanceTimersByTimeAsync(10_000)
    await loading
    jest.useRealTimers()
    const { olderCount, missing: places } = loader.getState()
    expect(places).toHaveLength(1)
    expect(olderCount).toBe(31)

    source.transaction.mockRejectedValue(Object.assign(new Error('bad'), { name: 'VerifyError' }))
    await loader.loadMissing()
    expect(loader.getState()).toMatchObject({ olderCount: 31, fromBlock: 911 })
  })

  it('gives no number of older executions when a block after the state is missing', async () => {
    const { loader } = setup({ 1010: () => Promise.reject(missing()) } as any, { nonce: 30 })
    await loader.loadMore()
    // The missing one may be an execution that the nonce does not count yet
    expect(loader.getState()).toMatchObject({ olderCount: undefined, fromBlock: 1011, missing: [{ block: 1010 }] })
  })

  it('adds what the index has by now, and says how many are not in it yet', async () => {
    const { loader, source, move } = setup({ 10: execution(10, 0), 20: execution(20, 1) }, { nonce: 2 })
    await loader.update()
    expect(source.entries).not.toHaveBeenCalled()
    await loader.loadMore()
    expect(loader.getState().unlistedCount).toBeUndefined()

    await move({ 30: execution(30, 2), 40: execution(40, 3) }, { nonce: 6, block: 60, lastBlock: 45 })
    expect(nonces(loader)).toEqual([3, 2, 1, 0])
    expect(loader.getState()).toMatchObject({ unlistedCount: 2, newerCount: 0, isLoading: false, olderCount: 0 })
    expect(source.transaction).toHaveBeenCalledTimes(4)

    await move({}, { nonce: 4, block: 60, lastBlock: 60 })
    expect(loader.getState().unlistedCount).toBeUndefined()
    await move({}, { nonce: 4, block: 70, lastBlock: 60 })
    expect(loader.getState().unlistedCount).toBe(0)
  })

  it('finds the nonce of the newest listed one also where many came after it', async () => {
    const { loader, state } = setup({ 10: execution(10, 0), 20: execution(20, 1) }, { nonce: 300 })
    Object.assign(state, { lastBlock: 30 })
    await loader.loadMore()
    expect(nonces(loader)).toEqual([1, 0])
    expect(loader.getState()).toMatchObject({ unlistedCount: 298, olderCount: 0 })
  })

  it('does not guess the nonce of the newest listed one where more can have come after it', async () => {
    const hidden = execution(20, 7)
    hidden.tx.input = '0x12345678'
    const { loader, state } = setup({ 20: hidden }, { nonce: 10 })
    Object.assign(state, { lastBlock: 30, lastTimestamp: 360 })
    await loader.loadMore()
    expect(loader.getState()).toMatchObject({
      olderCount: 9,
      isOlderUnsure: true,
      newerCount: 0,
      upTo: { block: 30, timestamp: 360 },
    })
    expect(loader.getState().unlistedCount).toBeUndefined()
    const more = setup({ 10: execution(10, 6), 20: hidden }, { nonce: 10 })
    Object.assign(more.state, { lastBlock: 30 })
    await more.loader.loadMore()
    expect(more.loader.getState()).toMatchObject({ olderCount: 6, isOlderUnsure: false, unlistedCount: 2 })
  })

  it('has the nonce and its block together where the state moves in between', async () => {
    const { loader, state, getNonce } = setup({ 10: execution(10, 0), 20: execution(20, 1) }, { nonce: 5 })
    Object.assign(state, { lastBlock: 30 })
    getNonce.mockImplementationOnce(async () => {
      Object.assign(state, { block: 1100, blockHash: '0x1100', lastBlock: 25 })
      return 4
    })
    await loader.loadMore()
    expect(loader.getState()).toMatchObject({ unlistedCount: 3, upTo: { block: 25 } })
  })

  it('counts from a newer nonce without a search or a loading state while the index stays', async () => {
    const { loader, source, state, move } = setup({ 10: execution(10, 0), 20: execution(20, 1) }, { nonce: 2 })
    Object.assign(state, { lastBlock: 30 })
    await loader.loadMore()
    source.entries.mockClear()
    const wasLoading = jest.fn()
    loader.subscribe(() => wasLoading(loader.getState().isLoading))
    await move({}, { nonce: 4, block: 1005, lastBlock: 30 })
    expect(loader.getState()).toMatchObject({ unlistedCount: 2 })
    expect(source.entries).not.toHaveBeenCalled()
    expect(wasLoading).not.toHaveBeenCalledWith(true)
  })

  it('counts from a newer nonce where the index names nothing of the Safe', async () => {
    const { loader, state, move } = setup({}, { nonce: 4 })
    Object.assign(state, { lastBlock: 30 })
    await loader.loadMore()
    expect(loader.getState()).toMatchObject({ olderCount: 4 })
    await move({}, { nonce: 5, block: 1005, lastBlock: 30 })
    expect(loader.getState()).toMatchObject({ olderCount: 5 })
  })

  it('does not count one without details as not listed', async () => {
    const { loader, state } = setup({ 10: execution(10, 8), 20: () => Promise.reject(missing()) } as any, { nonce: 10 })
    Object.assign(state, { lastBlock: 30 })
    await loader.loadMore()
    expect(loader.getState()).toMatchObject({ missing: [{ block: 20 }], items: [{ block: 10 }] })
    expect(loader.getState().unlistedCount).toBeUndefined()
  })

  it('starts at the newest end of the index where the first try failed', async () => {
    const { loader, source, state } = setup({ 10: execution(10, 0) }, { nonce: 1 })
    const failure = Object.assign(new Error('no'), { name: 'VerifyError' })
    source.entries.mockRejectedValueOnce(failure)
    await loader.loadMore()
    expect(loader.getState().error).toBe(failure)
    Object.assign(state, { block: 1100, lastBlock: 1050 })
    await loader.loadMore()
    expect(loader.getState()).toMatchObject({ upTo: { block: 1050 }, items: [{ block: 10 }] })
  })

  it('says that it goes no further than it could be read', async () => {
    const { loader, source, move } = setup({ 10: execution(10, 0) }, { nonce: 1 })
    await loader.loadMore()
    const { upTo } = loader.getState()
    source.entries.mockRejectedValue(Object.assign(new Error('no'), { name: 'VerifyError' }))
    await move({}, { nonce: 1, block: 20_000, lastBlock: 19_000 })
    expect(loader.getState().upTo).toEqual(upTo)
  })

  it('says that executions can be newer than the index where it lists none', async () => {
    const { loader, state, move } = setup({}, { nonce: 3 })
    Object.assign(state, { lastBlock: 30 })
    await loader.loadMore()
    expect(loader.getState()).toMatchObject({ olderCount: 3, isOlderUnsure: true })
    await move({ 25: execution(25, 3) }, { nonce: 4, block: 1100, lastBlock: 1050 })
    expect(nonces(loader)).toEqual([3])
    expect(loader.getState()).toMatchObject({ olderCount: 3, isOlderUnsure: false, unlistedCount: 0 })
  })

  describe('with the newest blocks, which are not in the index', () => {
    const range = { block: 150, timestamp: 1800, from: 101, isComplete: true, finalBlock: 120, by: 'blocks' } as const
    const read = (block: number, nonce: number): HeadRead => ({
      entry: { block, slot: 1, roles: 0, state: 'claim' },
      transaction: execution(block, nonce),
    })
    /** Of all blocks from `from` - 1 on. `branch`: after the chain dropped some */
    const toHashes = (from: number, branch: Record<number, string> = {}) =>
      new Map(Array.from({ length: 152 - from }, (_, i) => [150 - i, branch[150 - i] ?? `0x${150 - i}`]))
    const setupHead = async () => {
      const look = jest.spyOn(HeadHistory.prototype, 'look').mockReset()
      const check = jest.spyOn(HeadHistory.prototype, 'check').mockReset()
      const all = setup({ 90: execution(90, 0), 100: execution(100, 1) }, { base: 150, nonce: 4, lastBlock: 100 })
      Object.assign(all.source, { head: {} })
      const loader = new HistoryLoader(all.source as SwarmHistorySource, () => ({ ...all.state }), {
        ...{ ...safe, getNonce: all.getNonce },
      })
      return { ...all, loader, look, check }
    }
    afterAll(() => {
      jest.restoreAllMocks()
    })

    it('lists them before the others, and only once when the index has them too', async () => {
      const { loader, look, source, state } = await setupHead()
      look.mockResolvedValue({ reads: [read(140, 3), read(110, 2)], range })
      // Before the rest is loaded, there is nothing to count from
      await loader.lookAtHead({ kind: 'all' })
      expect(loader.getState().items).toHaveLength(0)
      expect(look.mock.calls[0][0]).toMatchObject({ above: { block: 100, hash: '0xend' }, isScan: true })
      await loader.loadMore()
      expect(nonces(loader)).toEqual([3, 2, 1, 0])
      expect(loader.getState()).toMatchObject({ head: range, unlistedCount: 0, newerCount: 0, headLoading: undefined })

      source.entries.mockResolvedValueOnce({
        entries: [
          { block: 110, slot: 1, roles: ROLE.EMITTER, state: 'claim' },
          { block: 100, slot: 1, roles: ROLE.EMITTER, state: 'claim' },
        ],
        ...{ more: false, indexFirst: 5, blocksFirst: 5 },
      })
      source.transaction.mockResolvedValueOnce(execution(110, 2))
      Object.assign(state, { lastBlock: 120 })
      await loader.update()
      expect(nonces(loader)).toEqual([3, 2, 1, 0])
      expect(loader.getState().items.map(({ block }) => block)).toEqual([140, 110, 100, 90])
    })

    it('says how many are missing still, and drops what the chain dropped', async () => {
      const { loader, look, check } = await setupHead()
      await loader.loadMore()
      expect(loader.getState().unlistedCount).toBe(2)
      look.mockResolvedValue({ reads: [read(140, 3)], range })
      await loader.lookAtHead({ kind: 'index' })
      expect(look.mock.calls[0][0].isScan).toBe(false)
      expect(nonces(loader)).toEqual([3, 1, 0])

      check.mockResolvedValue([])
      await loader.lookAtHead({ kind: 'check' })
      expect(nonces(loader)).toEqual([1, 0])
      await loader.lookAtHead({ kind: 'check' })
      expect(check).toHaveBeenCalledTimes(2)
    })

    it('shows what it found so far, keeps that after an error, and what an earlier look had below', async () => {
      const { loader, look } = await setupHead()
      await loader.loadMore()
      const part = {
        ...{ reads: [read(140, 3)], range: { ...range, from: 135, isComplete: false }, hashes: toHashes(135) },
      }
      const seen: unknown[] = []
      look.mockImplementationOnce(async ({ onPart }) => {
        onPart?.(part, 50)
        seen.push(loader.getState().headLoading, nonces(loader))
        throw new Error('timeout')
      })
      await loader.lookAtHead({ kind: 'all' })
      expect(seen).toEqual([{ done: 16, total: 50 }, [3, 1, 0]])
      expect(loader.getState()).toMatchObject({ headError: new Error('timeout'), headLoading: undefined })
      expect(nonces(loader)).toEqual([3, 1, 0])
      // The one between what was looked at and the index
      expect(loader.getState()).toMatchObject({ unlistedCount: 1, olderCount: 0 })

      look.mockResolvedValueOnce({ reads: [read(140, 3), read(110, 2)], range, hashes: toHashes(101) })
      await loader.lookAtHead({ kind: 'all' })
      look.mockResolvedValueOnce(part)
      await loader.lookAtHead({ kind: 'find', safeTxHash: '0x1' })
      expect(nonces(loader)).toEqual([3, 2, 1, 0])
      expect(loader.getState()).toMatchObject({ head: { from: 101, isComplete: true }, headError: undefined })

      // The chain dropped the blocks below: what was read of them is of no use
      look.mockResolvedValueOnce({ ...part, hashes: toHashes(135, { 134: '0xother' }) })
      await loader.lookAtHead({ kind: 'find', safeTxHash: '0x1' })
      expect(nonces(loader)).toEqual([3, 1, 0])
      expect(loader.getState()).toMatchObject({ head: { from: 135, isComplete: false }, unlistedCount: 1 })
    })

    it('lists what a look found that ended early, once it meets an earlier one, and checks the others', async () => {
      const { loader, look, check } = await setupHead()
      await loader.loadMore()
      const older = { ...range, block: 130 }
      look.mockResolvedValueOnce({ reads: [read(110, 2)], range: older, hashes: toHashes(101) })
      await loader.lookAtHead({ kind: 'all' })
      look.mockImplementationOnce(async ({ onPart }) => {
        const part = { reads: [read(140, 3)], range: { ...range, isComplete: false } }
        onPart?.({ ...part, range: { ...part.range, from: 135 }, hashes: toHashes(135) }, 50)
        expect(nonces(loader)).toEqual([2, 1, 0])
        onPart?.({ ...part, range: { ...part.range, from: 119 }, hashes: toHashes(119) }, 50)
        throw new Error('timeout')
      })
      check.mockImplementationOnce(async ([first]) => [first])
      await loader.lookAtHead({ kind: 'all' })
      expect(check).toHaveBeenCalledTimes(1)
      expect(nonces(loader)).toEqual([3, 1, 0])
      expect(loader.getState().headError).toEqual(new Error('timeout'))
    })

    it('keeps what the index leaves out, and what it named below the blocks that were read', async () => {
      const { loader, look, check } = await setupHead()
      await loader.loadMore()
      const byIndex = { ...range, by: 'index' } as const
      look.mockResolvedValueOnce({ reads: [read(140, 3)], range, hashes: toHashes(101) })
      await loader.lookAtHead({ kind: 'all' })
      const hashes = new Map([[150, '0x150']])
      look.mockResolvedValueOnce({ reads: [read(110, 2)], range: byIndex, hashes })
      check.mockImplementation(async (reads) => reads)
      await loader.lookAtHead({ kind: 'index' })
      expect(nonces(loader)).toEqual([3, 2, 1, 0])

      const newer = { ...range, block: 160, from: 145, isComplete: false }
      look.mockResolvedValueOnce({ reads: [read(148, 4)], range: newer, hashes: toHashes(145) })
      await loader.lookAtHead({ kind: 'find', safeTxHash: '0x1' })
      expect(look.mock.lastCall?.[0]).toMatchObject({ untilBlock: 150 })
      expect(nonces(loader)).toEqual([4, 3, 2, 1, 0])
      expect(loader.getState().head).toMatchObject({ block: 160, from: 101, isComplete: true, by: 'index' })

      loader.stopHead(true)
      check.mockResolvedValueOnce([])
      const next = new Map([[165, '0x165']])
      look.mockResolvedValueOnce({ reads: [read(110, 2)], range: { ...byIndex, block: 165 }, hashes: next })
      await loader.lookAtHead({ kind: 'index' })
      expect(nonces(loader)).toEqual([2, 1, 0])

      // Parts of a look that ended early meet it, and can not say more than the index did
      look.mockImplementationOnce(async ({ onPart }) => {
        onPart?.(
          {
            reads: [],
            range: { ...newer, block: 175, from: 166 },
            hashes: new Map([175, 165].map((block) => [block, `0x${block}`])),
          },
          50,
        )
        throw new Error('timeout')
      })
      await loader.lookAtHead({ kind: 'find', safeTxHash: '0x1' })
      expect(loader.getState().head).toMatchObject({ block: 175, from: 101, isComplete: true, by: 'index' })

      // Of the blocks that took the place of those, nothing is known. What is listed of the others stays
      const others = new Map([
        [180, '0x180'],
        [175, '0xother'],
      ])
      look.mockResolvedValueOnce({ reads: [], range: { ...newer, block: 180, from: 170 }, hashes: others })
      await loader.lookAtHead({ kind: 'find', safeTxHash: '0x1' })
      expect(loader.getState().head).toMatchObject({ from: 170, isComplete: false, by: 'blocks' })
      expect(nonces(loader)).toEqual([2, 1, 0])
    })

    it('checks what is listed also where the index fails for now, and says that it is late', async () => {
      const { loader, look, check } = await setupHead()
      await loader.loadMore()
      look.mockResolvedValueOnce({ reads: [read(140, 3)], range: { ...range, by: 'index' } })
      await loader.lookAtHead({ kind: 'index' })
      look.mockRejectedValueOnce(new Error('timeout'))
      check.mockResolvedValueOnce([])
      await loader.lookAtHead({ kind: 'index' })
      expect(nonces(loader)).toEqual([1, 0])
      expect(loader.getState()).toMatchObject({ headError: new Error('timeout'), isHeadLate: true })
    })

    it('counts what the index of these blocks left out between those it names', async () => {
      const { loader, look } = await setupHead()
      await loader.loadMore()
      look.mockResolvedValue({ reads: [read(140, 3)], range: { ...range, by: 'index' } })
      await loader.lookAtHead({ kind: 'index' })
      expect(nonces(loader)).toEqual([3, 1, 0])
      expect(loader.getState().unlistedCount).toBe(1)
    })

    it('forgets that one was newer than the state once the chain dropped it', async () => {
      const { loader, look, check } = await setupHead()
      await loader.loadMore()
      look.mockResolvedValue({ reads: [read(160, 4)], range: { ...range, block: 160 } })
      await loader.lookAtHead({ kind: 'index' })
      expect(loader.getState().newerCount).toBe(1)
      check.mockResolvedValue([])
      await loader.lookAtHead({ kind: 'check' })
      expect(loader.getState().newerCount).toBe(0)
    })

    it('goes on with a look that goes further only, and with none that nobody waits for', async () => {
      const { loader, look } = await setupHead()
      await loader.loadMore()
      const ends: Array<(result: undefined) => void> = []
      look.mockImplementation(() => new Promise((resolve) => ends.push(resolve)))
      const looks = [loader.lookAtHead({ kind: 'find', safeTxHash: '0x1' }), loader.lookAtHead({ kind: 'index' })]
      expect(look).toHaveBeenCalledTimes(1)
      looks.push(loader.lookAtHead({ kind: 'all' }))
      expect(look).toHaveBeenCalledTimes(2)
      expect(look.mock.calls.map(([{ isStopped }]) => isStopped())).toEqual([true, false])
      // The history is closed, but the transaction that was sent is still waited for
      loader.stopHead()
      expect(look.mock.calls[1][0].isStopped()).toBe(true)
      expect(look.mock.calls[2][0]).toMatchObject({ until: '0x1' })
      loader.stopHead()
      expect(look.mock.calls[2][0].isStopped()).toBe(false)
      loader.stopHead(true)
      expect(look.mock.calls[2][0].isStopped()).toBe(true)
      expect(look).toHaveBeenCalledTimes(3)
      expect(loader.getState().headLoading).toBeUndefined()
      ends.forEach((end) => end(undefined))
      await Promise.all(looks)
    })

    it('leaves none out when the index moves on, also if that could not be read yet', async () => {
      const { loader, look, source, state } = await setupHead()
      await loader.loadMore()
      look.mockImplementation(async ({ above }) => {
        const from = above.block + 1
        const reads = [read(140, 3), read(110, 2)].filter(({ entry }) => entry.block >= from)
        return { reads, range: { ...range, from } }
      })
      Object.assign(state, { lastBlock: 120 })
      source.entries.mockRejectedValue(Object.assign(new Error('of a test'), { name: 'VerifyError' }))
      await loader.lookAtHead({ kind: 'all' })
      expect(nonces(loader)).toEqual([3, 2, 1, 0])
      expect(loader.getState().head).toMatchObject({ from: 101 })
    })

    it('checks what is listed where the index of these blocks fails, and says that it is late', async () => {
      const { loader, look, check } = await setupHead()
      await loader.loadMore()
      look.mockResolvedValueOnce({ reads: [read(140, 3)], range: { ...range, by: 'index' } })
      await loader.lookAtHead({ kind: 'index' })
      expect(loader.getState().isHeadLate).toBe(false)
      look.mockResolvedValueOnce(undefined)
      check.mockResolvedValueOnce([])
      await loader.lookAtHead({ kind: 'index' })
      expect(nonces(loader)).toEqual([1, 0])
      expect(loader.getState().isHeadLate).toBe(true)
    })

    it('goes on to look for one that was sent where the index does not name it, and for a second one', async () => {
      const { loader, look } = await setupHead()
      await loader.loadMore()
      const ends: Array<(result: HeadResult) => void> = []
      look.mockImplementation(() => new Promise((resolve) => ends.push(resolve)))
      const settle = () => new Promise((resolve) => setTimeout(resolve))
      loader.lookAtHead({ kind: 'all' })
      await settle()
      loader.lookAtHead({ kind: 'find', safeTxHash: '0x1' })
      expect(look).toHaveBeenCalledTimes(1)
      ends[0]({ reads: [], range: { ...range, by: 'index' } })
      await settle()
      expect(look.mock.lastCall?.[0]).toMatchObject({ until: '0x1' })
      loader.lookAtHead({ kind: 'find', safeTxHash: '0x2' })
      expect(look).toHaveBeenCalledTimes(2)
      ends[1]({ reads: [], range, hashes: toHashes(101) })
      await settle()
      expect(look.mock.lastCall?.[0]).toMatchObject({ until: '0x2' })
      ends[2]({ reads: [], range, hashes: toHashes(101) })
      await settle()
      expect(look).toHaveBeenCalledTimes(3)
      expect(loader.getState().notFound).toEqual(['0x1', '0x2'])
    })

    it('does not look for one whose nonce another one used, nor again where each block was read', async () => {
      const { loader, look } = await setupHead()
      await loader.loadMore()
      const ends: Array<(result: HeadResult) => void> = []
      look.mockImplementation(() => new Promise((resolve) => ends.push(resolve)))
      const settle = () => new Promise((resolve) => setTimeout(resolve))
      loader.lookAtHead({ kind: 'all' })
      await settle()
      loader.lookAtHead({ kind: 'find', safeTxHash: '0x1', nonce: 3 })
      ends[0]({ reads: [read(140, 3)], range: { ...range, by: 'index' } })
      await settle()
      expect(look).toHaveBeenCalledTimes(1)
      expect(loader.getState().notFound).toBeUndefined()

      loader.lookAtHead({ kind: 'all' })
      await settle()
      loader.lookAtHead({ kind: 'find', safeTxHash: '0x2' })
      ends[1]({ reads: [], range, hashes: toHashes(101) })
      await settle()
      expect(look).toHaveBeenCalledTimes(2)
      expect(loader.getState().notFound).toEqual(['0x2'])
    })

    it('goes up to the newest block that the chain still has once it dropped some', async () => {
      const { loader, look, check } = await setupHead()
      await loader.loadMore()
      look.mockResolvedValue({ reads: [read(140, 3)], range, hashes: toHashes(101) })
      await loader.lookAtHead({ kind: 'all' })
      const chain = (first: number, dropped: number) =>
        new Map(
          Array.from({ length: 160 - first }, (_, i) => {
            const number = 159 - i
            const hash = number >= dropped ? `0xnew${number}` : `0x${number}`
            return [number, { number, hash, parentHash: '', timestamp: number * 12 }]
          }),
        )
      const checkWith = (headers: ReturnType<typeof chain>, isLeft: boolean) =>
        check.mockImplementationOnce(async function (this: HeadHistory, reads) {
          this.headers = headers
          return isLeft ? reads : []
        })
      checkWith(chain(140, 148), true)
      await loader.lookAtHead({ kind: 'check' })
      expect(check.mock.lastCall?.[2]?.get(150)).toBe('0x150')
      expect(loader.getState().head).toMatchObject({ block: 147, timestamp: 147 * 12, from: 101 })
      expect(nonces(loader)).toEqual([3, 1, 0])

      // An older head of the same chain says nothing of what comes after it
      check.mockResolvedValueOnce(undefined)
      await loader.lookAtHead({ kind: 'check' })
      expect(loader.getState().head).toMatchObject({ block: 147, from: 101 })
      const older = { ...range, block: 145, timestamp: 145 * 12 }
      look.mockResolvedValueOnce({ reads: [read(140, 3)], range: older, hashes: toHashes(101) })
      await loader.lookAtHead({ kind: 'all' })
      expect(loader.getState().head).toMatchObject({ block: 147, from: 101 })

      checkWith(chain(101, 101), false)
      await loader.lookAtHead({ kind: 'check' })
      expect(loader.getState().head).toBeUndefined()

      expect(nonces(loader)).toEqual([1, 0])
    })

    it('keeps what it has of a block that cannot be read now, and counts what is missing', async () => {
      const { loader, look, check, state } = await setupHead()
      await loader.loadMore()
      look.mockResolvedValueOnce({ reads: [read(140, 3)], range: { ...range, by: 'index' }, hashes: toHashes(150) })
      await loader.lookAtHead({ kind: 'index' })
      look.mockResolvedValueOnce({ reads: [], range: { ...range, unread: [140, 120] }, hashes: toHashes(101) })
      await loader.lookAtHead({ kind: 'all' })
      expect(nonces(loader)).toEqual([3, 1, 0])
      expect(loader.getState().unlistedCount).toBe(1)
      expect(loader.getState().head?.unread).toEqual([140, 120])

      // The next look has read one of them
      const part = { ...range, block: 155, from: 130, isComplete: false }
      const hashes = new Map([...toHashes(101), [155, '0x155']] as const)
      look.mockResolvedValueOnce({ reads: [read(140, 3)], range: part, hashes })
      await loader.lookAtHead({ kind: 'find', safeTxHash: '0x1' })
      expect(loader.getState().head).toMatchObject({ block: 155, from: 101, unread: [120] })

      // The index has the other one by now
      Object.assign(state, { lastBlock: 125 })
      check.mockImplementation(async (reads) => reads)
      await loader.lookAtHead({ kind: 'check' })
      expect(loader.getState().head).toMatchObject({ block: 155, unread: undefined })
    })

    it('looks again for one whose nonce was used after the blocks that were read', async () => {
      const { loader, look, state } = await setupHead()
      await loader.loadMore()
      const ends: Array<(result: HeadResult) => void> = []
      look.mockImplementation(() => new Promise((resolve) => ends.push(resolve)))
      const settle = () => new Promise((resolve) => setTimeout(resolve))
      loader.lookAtHead({ kind: 'all' })
      await settle()
      Object.assign(state, { block: 153, blockHash: '0x153' })
      loader.lookAtHead({ kind: 'find', safeTxHash: '0x1' })
      ends[0]({ reads: [], range, hashes: toHashes(101) })
      await settle()
      expect(loader.getState().notFound).toBeUndefined()
      expect(look.mock.lastCall?.[0]).toMatchObject({ until: '0x1' })
    })

    it('looks again where the nonce was used while the blocks were read', async () => {
      const { loader, look, state } = await setupHead()
      await loader.loadMore()
      look.mockImplementationOnce(async () => {
        Object.assign(state, { block: 153, blockHash: '0x153' })
        return { reads: [], range, hashes: toHashes(101) }
      })
      const newer = { ...range, block: 153 }
      look.mockResolvedValue({ reads: [], range: newer, hashes: new Map([...toHashes(101), [153, '0x153']] as const) })
      await loader.lookAtHead({ kind: 'find', safeTxHash: '0x1' })
      await new Promise((resolve) => setTimeout(resolve))
      expect(look).toHaveBeenCalledTimes(2)
      expect(loader.getState().notFound).toEqual(['0x1'])
    })

    it('takes what is new from an answer with an older head, and leaves the rest', async () => {
      const { loader, look, check } = await setupHead()
      await loader.loadMore()
      check.mockImplementation(async (reads) => reads)
      // Blocks were read while the index was asked for, whose head is older
      look.mockImplementationOnce(async ({ onPart }) => {
        onPart?.(
          { reads: [read(148, 4)], range: { ...range, from: 145, isComplete: false }, hashes: toHashes(145) },
          50,
        )
        const byIndex = { ...range, block: 147, finalBlock: 130, by: 'index' } as const
        return { reads: [read(110, 2)], range: byIndex, hashes: new Map([[147, '0x147']]) }
      })
      await loader.lookAtHead({ kind: 'all' })
      expect(nonces(loader)).toEqual([4, 2, 1, 0])
      const head = { block: 150, from: 101, isComplete: true, by: 'index', finalBlock: 120 }
      expect(loader.getState().head).toMatchObject(head)

      // The index left one out
      look.mockResolvedValueOnce({ reads: [read(140, 3)], range: { ...range, block: 146 }, hashes: toHashes(101) })
      await loader.lookAtHead({ kind: 'all' })
      expect(nonces(loader)).toEqual([4, 3, 2, 1, 0])
      expect(loader.getState().head).toMatchObject(head)
      // The chain dropped what comes after it
      look.mockResolvedValueOnce({ reads: [], range: { ...range, block: 146 }, hashes: toHashes(101) })
      check.mockImplementationOnce(async (reads) => reads.filter(({ entry }) => entry.block !== 148))
      await loader.lookAtHead({ kind: 'all' })
      expect(nonces(loader)).toEqual([3, 2, 1, 0])
    })

    it('says that it looks at the index only until there is a first answer', async () => {
      const { loader, look } = await setupHead()
      await loader.loadMore()
      const seen: unknown[] = []
      look.mockImplementation(async () => void seen.push(loader.getState().headLoading))
      await loader.lookAtHead({ kind: 'index' })
      expect(loader.getState()).toMatchObject({ headLoading: undefined, isHeadLate: true })
      await loader.lookAtHead({ kind: 'index' })
      expect(seen).toEqual([{}, undefined])
    })

    it('says that it reads the newest blocks until what was found there is listed', async () => {
      const { loader, look } = await setupHead()
      look.mockResolvedValue({ reads: [read(140, 3)], range: { ...range, by: 'index' } })
      const loading = loader.loadMore()
      await loader.lookAtHead({ kind: 'index' })
      expect(loader.getState()).toMatchObject({ isLoading: true, headLoading: {} })
      expect(loader.getState().head).toBeUndefined()
      // Not where nothing more comes
      look.mockRejectedValueOnce(new Error('timeout'))
      await loader.lookAtHead({ kind: 'all' })
      expect(loader.getState()).toMatchObject({ isLoading: true, headLoading: undefined })
      await loading
      expect(loader.getState()).toMatchObject({ headLoading: undefined, head: { block: 150 } })
    })

    it('does not wait long for the index before it lets the user ask for more', async () => {
      const { loader, look } = await setupHead()
      await loader.loadMore()
      look.mockImplementation(() => new Promise(() => {}))
      jest.useFakeTimers()
      loader.lookAtHead({ kind: 'index' })
      expect(loader.getState().headLoading).toEqual({})
      jest.advanceTimersByTime(10_000)
      jest.useRealTimers()
      expect(loader.getState().headLoading).toBeUndefined()
    })

    it('adds from an older head of an unknown chain only what the headers have', async () => {
      const { loader, look, check } = await setupHead()
      await loader.loadMore()
      const byIndex = { ...range, by: 'index' } as const
      look.mockResolvedValueOnce({ reads: [read(148, 4)], range: byIndex, hashes: new Map([[150, '0x150']]) })
      await loader.lookAtHead({ kind: 'index' })
      const reads = [read(142, 6), read(141, 5)]
      look.mockResolvedValue({ reads, range: { ...byIndex, block: 147 }, hashes: new Map([[147, '0xother']]) })
      check.mockRejectedValue(new Error('timeout'))
      await loader.lookAtHead({ kind: 'index' })
      expect(loader.getState()).toMatchObject({ head: byIndex, headError: new Error('timeout') })
      expect(loader.getState().items.map(({ block }) => block)).toEqual([148, 100, 90])

      check.mockImplementation(async (all) => all.filter(({ entry }) => entry.block !== 142))
      await loader.lookAtHead({ kind: 'index' })
      expect(loader.getState().items.map(({ block }) => block)).toEqual([148, 141, 100, 90])
    })

    it('stops looking for one that turned up elsewhere', async () => {
      const { loader, look } = await setupHead()
      await loader.loadMore()
      look.mockImplementation(() => new Promise(() => {}))
      loader.lookAtHead({ kind: 'find', safeTxHash: '0x1' })
      await new Promise((resolve) => setTimeout(resolve))
      await loader.lookAtHead({ kind: 'check' })
      expect(look.mock.calls[0][0].isStopped()).toBe(true)
      expect(loader.getState().headLoading).toBeUndefined()
    })

    it('lists one once that the index got just after its end was read', async () => {
      const { loader, look, source } = await setupHead()
      source.entries.mockResolvedValueOnce({
        entries: [140, 100].map((block) => ({ block, slot: 1, roles: ROLE.EMITTER, state: 'claim' })),
        ...{ more: false, indexFirst: 5, blocksFirst: 5 },
      })
      source.transaction.mockResolvedValueOnce(execution(140, 3))
      await loader.loadMore()
      look.mockResolvedValue({ reads: [read(145, 4), read(140, 3)], range, hashes: toHashes(101) })
      await loader.lookAtHead({ kind: 'all' })
      expect(loader.getState().items.map(({ block }) => block)).toEqual([145, 140, 100])
    })

    it('takes none for final that could not be checked', async () => {
      const { loader, look, check } = await setupHead()
      await loader.loadMore()
      look.mockResolvedValueOnce({ reads: [read(140, 3)], range, hashes: toHashes(101) })
      await loader.lookAtHead({ kind: 'all' })
      const newer = {
        reads: [],
        range: { ...range, block: 160, finalBlock: 145, by: 'index' },
        hashes: toHashes(101).set(160, '0x160'),
      } as HeadResult
      look.mockResolvedValue(newer)
      check.mockRejectedValueOnce(new Error('a header is missing')).mockImplementation(async (reads) => reads)
      await loader.lookAtHead({ kind: 'index' })
      expect(loader.getState().head).toMatchObject({ block: 160, finalBlock: 120 })
      // Nor does a look that joins them
      look.mockImplementationOnce(async ({ onPart }) => {
        const hashes = new Map([170, 160].map((block) => [block, `0x${block}`]))
        const part = { ...range, block: 170, from: 161, isComplete: false, finalBlock: 150 }
        onPart?.({ reads: [], range: part, hashes }, 70)
        throw new Error('timeout')
      })
      check.mockRejectedValueOnce(new Error('timeout'))
      await loader.lookAtHead({ kind: 'all' })
      expect(loader.getState().head).toMatchObject({ block: 170, from: 101, finalBlock: 120 })
      look.mockResolvedValue({
        ...newer,
        range: { ...newer.range, block: 180 },
        hashes: toHashes(101).set(180, '0x180'),
      })
      await loader.lookAtHead({ kind: 'index' })
      expect(loader.getState().head).toMatchObject({ block: 180, finalBlock: 145 })
      expect(nonces(loader)).toEqual([3, 1, 0])
    })

    it('does not count one without details as not listed where the newest blocks have others', async () => {
      const { loader, look, source } = await setupHead()
      const { transaction } = source
      const answer = transaction.getMockImplementation()!
      transaction.mockImplementation(async (place) => {
        if (place.block === 100) throw Object.assign(new Error('not there'), { name: 'Missing' })
        return answer(place)
      })
      await loader.loadMore()
      look.mockResolvedValue({ reads: [read(140, 3)], range: { ...range, by: 'index' } })
      await loader.lookAtHead({ kind: 'index' })
      expect(nonces(loader)).toEqual([3, 0])
      expect(loader.getState().unlistedCount).toBeUndefined()
    })

    it('remembers which transaction is in none of these blocks', async () => {
      const { loader, look } = await setupHead()
      await loader.loadMore()
      const { safeTxHash } = loader.getState().items[0] as Extract<HistoryItem, { kind: 'execution' }>
      look.mockResolvedValueOnce({ reads: [], range: { ...range, by: 'index' } })
      await loader.lookAtHead({ kind: 'find', safeTxHash: '0x1' })
      expect(loader.getState().notFound).toBeUndefined()
      // The state is of a block that the chain dropped since
      look.mockResolvedValueOnce({ reads: [], range, hashes: toHashes(101, { 150: '0xother' }) })
      await loader.lookAtHead({ kind: 'find', safeTxHash: '0x1' })
      expect(loader.getState().notFound).toBeUndefined()
      look.mockResolvedValue({ reads: [read(140, 1)], range, hashes: toHashes(101) })
      await loader.lookAtHead({ kind: 'find', safeTxHash })
      expect(loader.getState().notFound).toBeUndefined()
      await loader.lookAtHead({ kind: 'find', safeTxHash: '0x1' })
      expect(look.mock.lastCall?.[0]).toMatchObject({ until: '0x1', untilBlock: 150 })
      expect(loader.getState().notFound).toEqual(['0x1'])
    })
  })
})
