import { constants, Wallet } from 'ethers'
import { defaultAbiCoder, getAddress, hexConcat, hexZeroPad, joinSignature } from 'ethers/lib/utils'
import { Safe__factory } from '@/types/contracts/factories/@safe-global/safe-deployments/dist/assets/v1.4.1'
import { ROLE } from '../activity'
import type { SwarmBase, SwarmEntry, SwarmHistorySource, SwarmPlace, SwarmReach, SwarmTransaction } from '../client'
import { EXECUTION_FAILURE, EXECUTION_SUCCESS, hashSafeTx, SAFE_RECEIVED } from '../history'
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
    header: { number: block, timestamp: block * 12 },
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
  { base = 1000, nonce = 0, reachFirst = 0 } = {},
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
  const state = { block: base, lastBlock: 10_000 } as SwarmBase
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
})
