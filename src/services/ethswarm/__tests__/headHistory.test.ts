import { ROLE } from '../activity'
import type { SwarmEntry, SwarmHeadSource, SwarmTransaction } from '../client'
import { EXECUTION_SUCCESS } from '../history'
import { _INDEX_RETRY_DELAY, HeadHistory, type HeadOptions } from '../headHistory'

const SAFE = '0x0da0c3e52c977ed3cbc641ff02dd271c3ed55afe'
/** The end of a group of 64 blocks */
const ABOVE = { block: 127, hash: '0x127' }
const missing = () => Object.assign(new Error('not there'), { name: 'Missing' })

/** `names`: the positions in each block of the transactions that name the Safe */
const setup = (names: Record<number, number[]>, top = 170) => {
  const branch: Record<number, string> = {}
  const state = { top, hasIndex: false, end: undefined as number | undefined }
  const toHash = (block: number) => `0x${block}${branch[block] ?? ''}`
  const toTransaction = (block: number, index: number): SwarmTransaction => ({
    header: { number: block, hash: toHash(block), timestamp: block * 12 },
    tx: {
      ...{ hash: `${toHash(block)}-${index}`, index, from: '0x', to: SAFE, value: BigInt(0), input: '0x', status: 1 },
      logs: [{ index: 0, address: SAFE, topics: [EXECUTION_SUCCESS, `0xsafetx${block}`], data: '0x' }],
    },
  })
  const source = {
    entries: jest.fn(async () => {
      if (!state.hasIndex) throw missing()
      const entries: SwarmEntry[] = Object.entries(names).flatMap(([block, slots]) =>
        slots.map((slot) => ({ block: Number(block), slot: slot + 1, roles: ROLE.TO, state: 'head' as const })),
      )
      entries.push({ block: 130, slot: 9, roles: 0x01, state: 'claim' })
      return { entries, block: state.top, hash: toHash(state.top), timestamp: state.top * 12, finalBlock: 140 }
    }),
    transaction: jest.fn(async (_: string, { block, slot }: SwarmEntry): Promise<SwarmTransaction | undefined> => {
      return toTransaction(block, slot - 1)
    }),
    headers: jest.fn<ReturnType<SwarmHeadSource['headers']>, Parameters<SwarmHeadSource['headers']>>(
      async (above, from, count) => {
        const first = from?.block ?? state.top
        const last = Math.max(first - count + 1, above.block + 1, state.end ?? 0)
        const headers = Array.from({ length: Math.max(0, first - last + 1) }, (_, i) => {
          const [number, hash, parentHash] = [first - i, toHash(first - i), toHash(first - i - 1)]
          return { number, hash, parentHash, timestamp: number * 12 }
        })
        const reaches = last === above.block + 1
        const next = reaches || state.end === last ? null : { block: last - 1, hash: toHash(last - 1) }
        return { headers, reaches, next, finalBlock: 140 }
      },
    ),
    transactions: jest.fn(async (_: string, { number: block }: { number: number }) => {
      return (names[block] ?? []).map((index) => toTransaction(block, index))
    }),
  }
  const head = new HeadHistory(source, SAFE)
  const look = (options: Partial<HeadOptions> = {}) =>
    head.look({ above: ABOVE, isScan: true, isStopped: () => false, ...options })
  return { head, look, source, state, branch }
}

const places = (result?: { reads: Array<{ entry: SwarmEntry }> }) =>
  result?.reads.map(({ entry: { block, slot } }) => [block, slot])

describe('HeadHistory', () => {
  afterEach(() => {
    jest.restoreAllMocks()
    jest.useRealTimers()
  })

  it('reads each block down to the index, newest first, and each only once', async () => {
    const { look, source, state } = setup({ 168: [1, 4], 130: [0] })
    const onPart = jest.fn()
    const result = await look({ onPart })
    expect(places(result)).toEqual([
      [168, 5],
      [168, 2],
      [130, 1],
    ])
    expect(result?.range).toEqual({
      ...{ block: 170, timestamp: 2040, from: 128, isComplete: true, finalBlock: 140, by: 'blocks' },
    })
    expect(source.transactions).toHaveBeenCalledTimes(43)
    expect(onPart.mock.calls.map(([{ range, reads }, total]) => [range.from, range.isComplete, reads.length, total]))
      // Two pieces of 16 before the last one
      .toEqual([
        [155, false, 2, 43],
        [139, false, 2, 43],
      ])

    state.top = 172
    expect((await look())?.range.block).toBe(172)
    expect(source.transactions).toHaveBeenCalledTimes(45)
  })

  it('reads a block anew that took the place of another', async () => {
    const { look, source, branch } = setup({ 168: [1] })
    await look()
    branch[168] = '.5'
    const result = await look()
    expect(result?.reads[0].transaction.header.hash).toBe('0x168.5')
    expect(source.transactions).toHaveBeenCalledTimes(44)
  })

  it('takes the index of these blocks where there is one, and reads no others', async () => {
    const { look, source, state } = setup({ 168: [1], 130: [0] })
    state.hasIndex = true
    const result = await look({ isScan: false })
    // One that the Safe only sent did nothing to it
    expect(places(result)).toEqual([
      [168, 2],
      [130, 1],
    ])
    expect(result?.range).toMatchObject({ block: 170, from: 128, isComplete: true, by: 'index' })
    await look()
    expect(source.transactions).not.toHaveBeenCalled()

    // Its publisher names one that its block does not have
    source.transaction.mockResolvedValueOnce(undefined)
    expect(places(await look())).toEqual([[168, 2]])
  })

  it('stops reading blocks once the index answers, and reads them once it does not any more', async () => {
    const { look, source, state } = setup({ 130: [0] })
    state.hasIndex = true
    expect((await look())?.range.by).toBe('index')
    expect(source.transactions.mock.calls.length).toBeLessThan(20)
    source.transactions.mockClear()
    source.entries.mockRejectedValueOnce(new Error('timeout'))
    expect((await look())?.range.by).toBe('blocks')
  })

  it('reads no block while the index can still answer', async () => {
    const { look, source, state } = setup({ 168: [1] })
    state.hasIndex = true
    const readEntries = source.entries.getMockImplementation()!
    source.entries.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100))
      return readEntries()
    })
    expect((await look())?.range.by).toBe('index')
    expect(source.transactions).not.toHaveBeenCalled()
  })

  it('reads the blocks where the index does not name what it looks for', async () => {
    const { look, source, state } = setup({ 168: [1] })
    state.hasIndex = true
    await look()
    // Sent through another contract
    source.entries.mockResolvedValue({ entries: [], block: 170, hash: '0x170', timestamp: 2040, finalBlock: 140 })
    expect(await look({ until: '0xsafetx168' })).toMatchObject({ range: { by: 'blocks', from: 155 }, reads: [{}] })
    // Without being asked to, only what the index says
    expect(await look({ isScan: false })).toMatchObject({ range: { by: 'index' }, reads: [] })
  })

  it('does not take the approval of a transaction for its execution', async () => {
    const { look, source, state } = setup({ 168: [1] })
    state.hasIndex = true
    expect((await look({ until: '0xsafetx168' }))?.range.by).toBe('index')
    source.transaction.mockImplementation(async (_, { block, slot }) => {
      const read = (await setup({}).source.transaction('', { block, slot, roles: 0, state: 'head' }))!
      return { ...read, tx: { ...read.tx, logs: [{ ...read.tx.logs[0], topics: ['0xapproved', '0xsafetx168'] }] } }
    })
    expect((await look({ until: '0xsafetx168' }))?.range.by).toBe('blocks')
  })

  it('lists the others where a transaction of the index could not be read, and asks again at once', async () => {
    const { look, source, state } = setup({ 168: [1], 160: [0] })
    state.hasIndex = true
    source.transaction.mockRejectedValueOnce(missing())
    const all = [
      [168, 2],
      [160, 1],
    ]
    const first = await look({ isScan: false })
    expect(first?.range.unread).toHaveLength(1)
    expect(places(first)).toHaveLength(1)
    expect(places(await look({ isScan: false }))).toEqual(all)
    // Each block has it as well
    source.transaction.mockRejectedValueOnce(missing())
    const scanned = await look()
    expect(scanned?.range.by).toBe('blocks')
    expect(places(scanned)).toEqual(all)
  })

  it('goes on where one block cannot be read, and reads it again with the next look', async () => {
    const { look, source } = setup({ 168: [1], 160: [0], 130: [0] })
    const read = source.transactions.getMockImplementation()!
    source.transactions.mockImplementation(async (safe, header) => {
      if (header.number === 160) throw missing()
      return read(safe, header)
    })
    const result = await look()
    expect(result?.range).toMatchObject({ from: 128, isComplete: true, unread: [160] })
    expect(places(result)).toEqual([
      [168, 2],
      [130, 1],
    ])
    source.transactions.mockImplementation(read)
    const next = await look()
    expect(next?.range.unread).toBeUndefined()
    expect(places(next)).toHaveLength(3)

    source.transactions.mockRejectedValue(missing())
    await expect(
      new HeadHistory(source, SAFE).look({ above: ABOVE, isScan: true, isStopped: () => false }),
    ).rejects.toThrow()
  })

  it('takes from the index what the block itself does not say', async () => {
    const { look, source, state } = setup({ 168: [1], 160: [0] })
    state.hasIndex = true
    const read = source.transactions.getMockImplementation()!
    source.transactions.mockImplementation(async (safe, header) => {
      if (header.number === 160) throw missing()
      return read(safe, header)
    })
    // The one that the index names in the newer block can't be read
    const readOne = source.transaction.getMockImplementation()!
    source.transaction.mockImplementation(async (safe, entry) => {
      if (entry.block === 168) throw missing()
      return readOne(safe, entry)
    })
    const now = Date.now()
    source.entries.mockRejectedValueOnce(new Error('timeout'))
    await expect(look({ isScan: false })).rejects.toThrow('timeout')
    jest.spyOn(Date, 'now').mockReturnValue(now + 11_000)
    // Slow again, so it takes longer than the blocks
    const readEntries = source.entries.getMockImplementation()!
    source.entries.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100))
      return readEntries()
    })
    const result = await look()
    expect(result?.range).toMatchObject({ by: 'blocks', unread: [160] })
    expect(places(result)).toEqual([
      [168, 2],
      [160, 1],
    ])
  })

  it('keeps what the blocks say where the index answers later and leaves it out', async () => {
    const { look, source } = setup({ 168: [1], 160: [0] })
    const read = source.transactions.getMockImplementation()!
    source.transactions.mockImplementation(async (safe, header) => {
      if (header.number === 160) throw missing()
      return read(safe, header)
    })
    const now = Date.now()
    source.entries.mockRejectedValueOnce(new Error('timeout'))
    await expect(look({ isScan: false })).rejects.toThrow('timeout')
    jest.spyOn(Date, 'now').mockReturnValue(now + 11_000)
    source.entries.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100))
      return { entries: [], block: 170, hash: '0x170', timestamp: 2040, finalBlock: 140 }
    })
    const result = await look()
    expect(result?.range).toMatchObject({ by: 'blocks', unread: [160] })
    expect(places(result)).toEqual([[168, 2]])
  })

  it('keeps what comes after an older head of the same chain', async () => {
    const { head, look, state, branch } = setup({ 168: [1], 150: [0] })
    const { reads, hashes } = (await look())!
    state.top = 160
    expect(await head.check(reads, ABOVE, hashes)).toBeUndefined()
    for (let block = 155; block <= 170; block++) branch[block] = 'b'
    expect((await head.check(reads, ABOVE, hashes))?.map(({ entry }) => entry.block)).toEqual([150])
  })

  it('lists what the index names although one of it timed out', async () => {
    const { look, source, state } = setup({ 168: [1], 160: [0] })
    state.hasIndex = true
    source.transaction.mockRejectedValueOnce(new Error('timeout'))
    expect(places(await look({ isScan: false }))).toHaveLength(1)
    source.transaction.mockRejectedValue(new Error('timeout'))
    await expect(look({ isScan: false })).rejects.toThrow('timeout')
  })

  it('looks for the newest block that is the same as before', async () => {
    const { head, look, branch, state } = setup({ 168: [1] }, 190)
    const known = (await look())!.hashes
    for (let block = 160; block <= 190; block++) branch[block] = 'b'
    expect(await head.check([], ABOVE, known)).toEqual([])
    expect(head.headers?.get(159)?.hash).toBe(known?.get(159))
    // Less than that says what is gone, but not what is left
    state.end = 170
    expect(await head.check([], ABOVE, known)).toEqual([])
    expect(head.headers).toBeUndefined()
  })

  it('does not take the event of another contract for the execution', async () => {
    const { look, source } = setup({ 168: [1], 130: [0] })
    const read = source.transactions.getMockImplementation()!
    source.transactions.mockImplementation(async (safe, header) => {
      const found = await read(safe, header)
      if (header.number === 168)
        Object.assign(found[0].tx.logs[0], { address: '0x1', topics: [EXECUTION_SUCCESS, '0xsafetx130'] })
      return found
    })
    expect(places(await look({ until: '0xsafetx130' }))).toContainEqual([130, 1])
  })

  it('keeps what the index says where the blocks cannot be read', async () => {
    const { look, source, state } = setup({ 168: [1] })
    state.hasIndex = true
    source.transactions.mockRejectedValue(new Error('timeout'))
    expect(await look({ until: '0xother' })).toMatchObject({ range: { by: 'index' }, reads: [{}] })
  })

  it('asks the index again after a mishap, which says nothing of it', async () => {
    const { look, source, state } = setup({ 168: [1] })
    state.hasIndex = true
    source.entries.mockRejectedValueOnce(new Error('timeout'))
    await expect(look({ isScan: false })).rejects.toThrow('timeout')
    expect((await look({ isScan: false }))?.range.by).toBe('index')
  })

  it('does not ask again for some time where there is no index, nor where it has nothing to go on from', async () => {
    jest.useFakeTimers()
    const { look, source } = setup({})
    await expect(look({ isScan: false })).resolves.toBeUndefined()
    await look({ isScan: false })
    expect(source.entries).toHaveBeenCalledTimes(1)
    jest.setSystemTime(Date.now() + _INDEX_RETRY_DELAY + 1)
    await look({ isScan: false, above: { block: 126, hash: '0x126' } })
    expect(source.entries).toHaveBeenCalledTimes(1)
    await look({ isScan: false })
    expect(source.entries).toHaveBeenCalledTimes(2)
    expect(source.headers).not.toHaveBeenCalled()
  })

  it('ends where it has found what it looks for, or is stopped', async () => {
    const { look, source } = setup({ 168: [1], 130: [0] })
    const result = await look({ until: '0xsafetx168' })
    expect(result?.range).toMatchObject({ block: 170, from: 155, isComplete: false })
    expect(source.transactions).toHaveBeenCalledTimes(16)
    // Down to what was found earlier, so that nothing is left out
    expect((await look({ until: '0xsafetx168', untilBlock: 150 }))?.range.from).toBe(139)
    let isStopped = false
    source.transactions.mockImplementation(async () => {
      isStopped = true
      return []
    })
    await expect(look({ isStopped: () => isStopped })).resolves.toBeUndefined()
  })

  it('says when headers are missing, and finds nothing where nothing is newer', async () => {
    const { look, state } = setup({ 168: [1] })
    state.end = 150
    const onPart = jest.fn()
    await expect(look({ onPart })).rejects.toThrow('did not return the headers')
    expect(onPart).toHaveBeenLastCalledWith(
      expect.objectContaining({ range: expect.objectContaining({ from: 150 }) }),
      43,
    )
    const { look: lookAtNone, source } = setup({}, 127)
    await expect(lookAtNone()).resolves.toBeUndefined()
    // The node does not even have the newest one
    source.headers.mockResolvedValueOnce({ headers: [], reaches: false, next: null, finalBlock: 140 })
    await expect(lookAtNone()).rejects.toThrow('did not return the headers')
    source.headers.mockResolvedValue(null)
    await expect(lookAtNone()).rejects.toThrow('within reach')
  })

  it('checks with the headers alone what is still in the chain', async () => {
    const { head, look, source, state, branch } = setup({ 168: [1], 160: [0] })
    const { reads } = (await look())!
    source.transactions.mockClear()
    source.headers.mockClear()
    state.top = 175
    branch[168] = '.5'
    expect(places({ reads: (await head.check(reads, ABOVE))! })).toEqual([[160, 1]])
    expect(source.headers).toHaveBeenCalledTimes(1)
    expect(source.transactions).not.toHaveBeenCalled()
    state.end = 165
    await expect(head.check(reads, ABOVE)).rejects.toThrow('did not return the headers')
  })
})
