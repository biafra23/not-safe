import {
  _IDLE_LIMIT,
  _LONG_IDLE_LIMIT,
  connectSwarm,
  _SILENCE_LIMIT,
  _START_LIMIT,
  _WATCH_DELAY,
  type FreedomSource,
  type FreedomUsage,
} from '../client'
import type { SwarmEntry } from '../client'
import * as debugLog from '../debugLog'
import { formatTime } from '../format'

const freedom = {
  isFreedom: jest.fn(() => false),
  serveFreedom: jest.fn(),
  freedomConnected: jest.fn(async () => true),
}
const nodeCandidates = jest.fn()

jest.mock('/ethswarm/src/node.mjs', () => ({ nodeCandidates: () => nodeCandidates(), sharedOrigin: () => false }), {
  virtual: true,
})
jest.mock('/ethswarm/src/config.mjs', () => ({ parseConfig: JSON.parse }), { virtual: true })
jest.mock(
  '/ethswarm/src/freedom.mjs',
  () => ({
    isFreedom: () => freedom.isFreedom(),
    serveFreedom: () => freedom.serveFreedom(),
    freedomConnected: () => freedom.freedomConnected(),
  }),
  { virtual: true },
)

type Call = { id: number; op: string; args: any }

/** `answer` gives the value of a call, or throws its error. Undefined is no answer */
let answer: (call: Call) => unknown
let worker: FakeWorker

class FakeWorker extends EventTarget {
  isTerminated = false
  readonly ops: string[] = []
  readonly args: Record<string, any> = {}

  constructor() {
    super()
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    worker = this
  }

  emit(data: unknown) {
    this.dispatchEvent(Object.assign(new Event('message'), { data }))
  }

  breakDown() {
    this.dispatchEvent(Object.assign(new Event('error'), { message: '' }))
  }

  postMessage(call: Call) {
    this.ops.push(call.op)
    this.args[call.op] = call.args
    setTimeout(() => {
      if (this.isTerminated) return
      try {
        const value = answer(call)
        if (value !== undefined) this.emit({ type: 'reply', id: call.id, ok: true, value })
      } catch (e) {
        const { name, message } = e as Error
        this.emit({ type: 'reply', id: call.id, ok: false, error: { name, message } })
      }
    })
  }

  terminate() {
    this.isTerminated = true
  }
}

const snapshot = { block: 150, timestamp: 0 }
const block = { block: 200, blockHash: '0x', timestamp: 1, firstBlock: 100, base: snapshot, atBase: null }
const atSnapshot = { ...block, ...snapshot, blockHash: '0x15', atBase: { name: 'Asked', message: 'asked for' } }
const none = {
  used: false,
  index: null,
  updated: null,
  stale: null,
  newer: [],
  error: { name: 'Missing', message: 'not there' },
}
const works = ({ op }: Call) =>
  ({ catalog: none, init: {}, setNode: {}, stateBlock: block, newestLogBlock: { block: 300, timestamp: 2 } }[op])
const own = { kind: 'http', url: 'http://own', why: '' }
const gateway = { kind: 'http', url: 'http://gateway', why: '' }

describe('connectSwarm', () => {
  const originals = { fetch: global.fetch, Worker: global.Worker }

  beforeEach(() => {
    global.fetch = jest.fn(async () => ({ ok: true, text: async () => '{"anchor":{"period":1943}}' })) as any
    global.Worker = FakeWorker as any
    nodeCandidates.mockReturnValue([own, gateway])
    answer = works
    freedom.serveFreedom.mockClear()
  })

  afterAll(() => {
    Object.assign(global, originals)
  })

  const connect = (options = {}) => connectSwarm(options, new AbortController().signal)

  it('asks for the newest blocks of a history', async () => {
    const headers = [{ number: 330, hash: '0x330', timestamp: 9 }]
    const page = { headers, reaches: false, next: { block: 329, hash: '0x329' }, final: 310 }
    let head: unknown = null
    answer = (call) => {
      if (call.op === 'newestLogBlock') return { block: 300, blockHash: '0x300', timestamp: 2 }
      if (call.op === 'addressHead') return head
      if (call.op === 'headSince') return page
      if (call.op === 'headTxs') return { header: headers[0], txs: [{ hash: '0x1', index: 3 }] }
      if (call.op === 'entryTx') throw Object.assign(new Error('no such one'), { name: 'NotThere' })
      return works(call)
    }
    const { base, history } = await connect()
    expect(base.lastBlockHash).toBe('0x300')
    expect(worker.args.init).toMatchObject({ config: { addrTip: true } })
    const above = { block: 300, hash: '0x300' }
    await expect(history.head?.entries('0x01', above)).resolves.toBeNull()
    const from = { block: 330, hash: '0x330' }
    const entry = { block: 320, slot: 1, roles: 2, state: 'head', from }
    head = { entries: [entry, { ...entry, roles: 8 }], from }
    await expect(history.head?.entries('0x01', above)).resolves.toEqual({
      ...{ entries: [{ ...entry, roles: 10 }], block: 330, hash: '0x330', timestamp: 9, finalBlock: 310 },
    })
    await expect(history.head?.transaction('0x01', entry as SwarmEntry)).resolves.toBeUndefined()
    await expect(history.head?.headers(above, null, 16)).resolves.toMatchObject({ ...page, finalBlock: 310 })
    await expect(history.head?.transactions('0x01', { number: 330, hash: '0x330' })).resolves.toEqual([
      { header: headers[0], tx: { hash: '0x1', index: 3 } },
    ])
  })

  it('asks the worker for the debug log first, where it is on', async () => {
    await connect()
    expect(worker.ops).not.toContain('debug')

    jest.spyOn(debugLog, 'isDebug').mockReturnValueOnce(true)
    const info = jest.spyOn(console, 'info').mockImplementation(() => {})
    const debug = jest.spyOn(console, 'debug').mockImplementation(() => {})
    const stack = 'Error: trapped\n at worker'
    answer = (call) => (call.op === 'debug' ? true : works(call))
    const { rpc } = await connect()
    expect(worker.ops.slice(0, 2)).toEqual(['debug', 'init'])
    expect(info).toHaveBeenCalledWith('[swarm] reads from http://own: ')

    // The worker's stack, not that of the page
    answer = () => undefined
    const failed = rpc('eth_getBalance', ['0x1', 'latest'])
    await new Promise((resolve) => setTimeout(resolve))
    const id = worker.ops.length
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    worker.emit({ type: 'reply', id, ok: false, error: { name: 'Error', message: 'trapped', stack } })
    await expect(failed).rejects.toMatchObject({ message: 'trapped', stack })
    expect(warn.mock.calls[0][0]).toMatch(/rpc eth_getBalance 0x1 at block 200 .*Error: trapped\n at worker$/)
    ;[info, debug, warn].forEach((spy) => spy.mockRestore())
  })

  it('starts without the lines of the worker where those can not be had', async () => {
    jest.spyOn(debugLog, 'isDebug').mockReturnValueOnce(true)
    const spies = (['info', 'debug', 'warn'] as const).map((level) => jest.spyOn(console, level).mockImplementation())
    answer = (call) => {
      if (call.op === 'debug') throw new Error('no debug.mjs')
      return works(call)
    }
    await expect(connect()).resolves.toBeDefined()
    expect(worker.ops.slice(0, 2)).toEqual(['debug', 'init'])
    spies.forEach((spy) => spy.mockRestore())
  })

  it('does not wait for the debug log for long, and says so', async () => {
    jest.spyOn(debugLog, 'isDebug').mockReturnValueOnce(true)
    const spies = (['info', 'debug', 'warn'] as const).map((level) => jest.spyOn(console, level).mockImplementation())
    // Only the wait for it, which is the one of this length
    const { setTimeout: original } = window
    const timer = jest
      .spyOn(window, 'setTimeout')
      .mockImplementation(((run: () => void, ms?: number) => original(run, ms === 10_000 ? 0 : ms)) as any)
    answer = (call) => (call.op === 'debug' ? undefined : works(call))
    const started = jest.spyOn(window, 'setInterval')
    const ended = jest.spyOn(window, 'clearInterval')
    await expect(connect()).resolves.toBeDefined()
    expect(worker.ops.slice(0, 2)).toEqual(['debug', 'init'])
    expect(spies[2]).toHaveBeenCalledWith(expect.stringContaining('the log can lack the reads'))
    // Else it would be taken for stuck once nothing is asked for a while
    expect(started.mock.results.map(({ value }) => value)).toEqual(ended.mock.calls.map(([id]) => id))
    worker.emit({ type: 'reply', id: 1, ok: false, error: { name: 'Error', message: 'no debug.mjs' } })
    await new Promise((resolve) => original(resolve))
    expect(spies[2]).toHaveBeenLastCalledWith(expect.stringContaining('nothing from within the reader: no debug.mjs'))
    ;[started, ended, timer, ...spies].forEach((spy) => spy.mockRestore())
  })

  it('finds Safes of an owner, and says what is not known of one', async () => {
    const [safe, proxy] = [`0x${'a'.repeat(40)}`, `0x${'b'.repeat(40)}`]
    let check: unknown
    let kinds = [{ kind: 1 }, { kind: 2 }]
    answer = (call) => {
      if (call.op === 'ownsSafe') return check
      if (call.op !== 'controlled') return works(call)
      expect(call.args).toEqual({ address: '0x1', from: 0, limit: 1000 })
      const entries = [
        { contract: safe, kind: 1 },
        { contract: proxy, kind: 2 },
      ]
      return { block: 64, timestamp: 7, kinds, entries, next: 1000 }
    }
    const { owners } = await connect()
    const found = await owners.find('0x1')
    expect(found).toMatchObject({ block: 64, timestamp: 7, next: 1000 })
    expect(found.safes.map((address) => address.toLowerCase())).toEqual([safe])

    const codeHash = '0xd7d408ebcd99b2b70be43e20253d6d92a8ea8fab29bd3be7f55b10032331fb4c'
    const controls = { block: 9, result: 'controls', threshold: BigInt(2), owners: BigInt(3), version: '1.4.1' }
    // Another contract with the storage of a Safe
    check = { ...controls, codeHash: `0x${'1'.repeat(64)}` }
    await expect(owners.check('0x1', safe)).resolves.toEqual({ block: 9, result: 'otherCode' })
    check = { ...controls, codeHash }
    await expect(owners.check('0x1', safe)).resolves.toEqual({
      ...{ block: 9, result: 'owner', threshold: 2, owners: 3, version: '1.4.1' },
    })
    check = { block: 9, result: 'refuted', reason: 'notOnList' }
    await expect(owners.check('0x1', safe)).resolves.toEqual({ block: 9, result: 'notOwner' })
    check = { block: 9, result: 'refuted', reason: 'notListed' }
    await expect(owners.check('0x1', safe)).resolves.toEqual({ block: 9, result: 'notKnown' })
    check = { block: 9, result: 'unproven', error: 'a record is missing' }
    await expect(owners.check('0x1', safe)).resolves.toMatchObject({
      ...{ result: 'unknown', reason: 'a record is missing' },
    })
    kinds = [{ kind: 2 }]
    await expect(owners.find('0x1')).rejects.toThrow('does not cover Safes')
    check = { noWholeBase: true }
    await expect(owners.check('0x1', safe)).rejects.toThrow('only a part of the state')
    check = null
    await expect(owners.check('0x1', safe)).rejects.toThrow('does not have the state')
  })

  it('goes on to the next node, and says until when it can', async () => {
    let bases = 0
    answer = (call) => (call.op === 'stateBlock' && bases++ === 0 ? null : works(call))
    const { node, expires, base } = await connect()
    expect(node).toBe('http://gateway')
    expect(expires).toBe(1_799_204_951)
    expect(base).toMatchObject({ block: 200, lastBlock: 300 })
  })

  it('asks each node for the catalog before the first read, and says where the sources are from', async () => {
    const update = { used: true, index: 3, updated: 5, stale: null, newer: [], error: null }
    let bases = 0
    const asked: unknown[] = []
    answer = (call) => {
      if (call.op === 'catalog') return asked.push(call.args) === 1 ? none : update
      return call.op === 'stateBlock' && bases++ === 0 ? null : works(call)
    }
    const { sources } = await connect()
    expect(sources).toEqual({ from: 'catalog', index: 3, updated: 5, stale: null, newer: [] })
    expect(worker.ops).toEqual([
      ...['init', 'catalog', 'newestLogBlock', 'stateBlock'],
      ...['setNode', 'catalog', 'newestLogBlock', 'stateBlock'],
    ])
    // The worker says nothing of an option that it does not know
    expect(worker.args.init).toMatchObject({ evm: true })
    expect(asked[0]).toMatchObject({ owner: '0xddb31d6304da1c5c0a4df96c72ee373ea4103fdb', from: expect.any(Number) })

    answer = works
    expect((await connect()).sources).toMatchObject({ from: 'build', isMissing: true })
    answer = (call) =>
      call.op === 'catalog' ? { ...none, error: { name: 'Error', message: 'it is odd' } } : works(call)
    expect((await connect()).sources).toEqual({ from: 'build', reason: 'it is odd', isMissing: true })
  })

  it.each(['Error', 'Stale'])(
    'goes back to the built-in sources where those of the catalog give no state (%s)',
    async (name) => {
      let isCatalog = false
      answer = (call) => {
        if (call.op === 'catalog') {
          isCatalog = !!call.args.owner
          return { ...none, used: isCatalog, index: 3, updated: 5, error: null }
        }
        if (call.op === 'newestLogBlock' && isCatalog) throw Object.assign(new Error('no head'), { name })
        return works(call)
      }
      const { node, sources } = await connect()
      expect(node).toBe('http://own')
      expect(sources).toEqual({ from: 'build', reason: 'the state could not be read from the sources in the catalog' })
    },
  )

  it('fails when the worker does not start, also with another node to try', async () => {
    answer = ({ op }) => {
      if (op === 'init') worker.breakDown()
    }
    await expect(connect()).rejects.toThrow('one of its modules did not load')
    expect(worker.ops).toEqual(['init'])
    expect(worker.isTerminated).toBe(true)
  })

  it('fails when the worker broke down before the first call', async () => {
    nodeCandidates.mockReturnValue([{ ...own, probe: true }, gateway])
    const fetchConfig = global.fetch
    global.fetch = jest.fn((url: string) => {
      if (url.endsWith('/health')) worker.breakDown()
      return (fetchConfig as any)(url)
    }) as any
    await expect(connect()).rejects.toThrow('one of its modules did not load')
    expect(worker.ops).toEqual([])
  })

  it('has the Safe tried first for the newer state, and says why it is the older one', async () => {
    const asked: unknown[] = []
    let atBase: unknown = null
    answer = (call) => {
      if (call.op !== 'stateBlock') return works(call)
      asked.push(call.args)
      return atBase ? { ...atSnapshot, atBase } : block
    }
    expect((await connect({ getSafeAddress: () => '0x0a' })).base).toMatchObject({ block: 200, snapshot })
    expect(asked).toEqual([
      { probes: ['0x0a', '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2'], slots: expect.any(Array), head: true },
    ])

    asked.length = 0
    atBase = { name: 'NoVersion', message: '' }
    const { base } = await connect()
    expect(base).toMatchObject({ block: 150, timestamp: 0, snapshotReason: 'this Swarm node has no newer ones' })
    expect(base.snapshot).toBeUndefined()
    expect(asked).toEqual([{ probes: ['0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2'], head: true }])
    atBase = { name: 'NoStorage', message: '' }
    expect((await connect()).base.snapshotReason).toContain('not the newer storage')
    atBase = { name: 'Missing', message: 'chunk 1' }
    expect((await connect()).base.snapshotReason).toBe('newer ones could not be read (chunk 1)')
  })

  it('tells a contract that gives no balance at the snapshot from a snapshot that cannot be read', async () => {
    let given: unknown = { status: 'done', output: '0x01' }
    answer = (call) => (call.op === 'baseCall' ? given : works(call))
    const { snapshotCall } = await connect()
    expect(await snapshotCall('0x0a', '0x')).toBe('0x01')
    given = { status: 'reverted', output: '0x' }
    expect(await snapshotCall('0x0a', '0x')).toBeUndefined()
    given = { noWholeBase: true }
    await expect(snapshotCall('0x0a', '0x')).rejects.toThrow('the snapshot could not be read')
  })

  it('does not try the newer state in Freedom Browser before the user connected the site', async () => {
    nodeCandidates.mockReturnValue([{ kind: 'freedom', why: '' }])
    const asked: any[] = []
    answer = (call) => {
      if (call.op === 'setFreedomBudget') return { msLeft: 0 }
      if (call.op !== 'stateBlock') return works(call)
      asked.push(call.args.probes.length)
      return call.args.probes.length ? block : atSnapshot
    }
    freedom.freedomConnected.mockResolvedValueOnce(false)
    expect((await connect()).base).toMatchObject({ block: 150, snapshotReason: expect.stringContaining('Freedom') })
    expect((await connect()).base).toMatchObject({ block: 200 })
    expect(asked).toEqual([0, 1])
  })

  it('goes on to newer blocks, which need not be final, and says when the chain dropped the last one', async () => {
    answer = (call) => (call.op === 'stateBlock' ? { ...block, isFinal: false } : works(call))
    const { base, toNewest, blockTime } = await connect()
    expect(base).toMatchObject({ block: 200, isHead: true })

    const newer = { ...block, block: 205, blockHash: '0x05', timestamp: 7, isFinal: false }
    answer = (call) => {
      if (call.op === 'newestLogBlock') throw new Error('timeout')
      return newer
    }
    expect(await toNewest()).toEqual({
      ...{ block: 205, blockHash: '0x05', timestamp: 7, firstBlock: 100, lastBlock: 300, lastTimestamp: 2 },
      ...{ snapshot, isHead: true },
    })
    expect(await blockTime(205)).toBe(7)
    answer = (call) => (call.op === 'stateBlock' ? { ...newer, isFinal: true } : { block: 206, timestamp: 8 })
    const final = await toNewest()
    expect(final).toMatchObject({ block: 205, lastBlock: 206 })
    expect(final?.isHead).toBeUndefined()

    answer = (call) => (call.op === 'stateBlock' ? atSnapshot : works(call))
    await expect(toNewest()).rejects.toMatchObject({ name: 'DroppedError' })
  })

  it('goes back to the older block as a whole: nothing more is answered at the newer one', async () => {
    const newer = await connect()
    const pending = newer.rpc('eth_call', []).catch((e) => e)
    answer = (call) => {
      if (call.op === 'stateBlock') return expect(call.args).toEqual({}) ?? atSnapshot
      return { result: '0x07' }
    }
    const older = await newer.toSnapshot('it is missing')
    expect(await pending).toMatchObject({ name: 'ClosedError' })
    await expect(newer.rpc('eth_call', [])).rejects.toMatchObject({ name: 'ClosedError' })
    await expect(newer.newestAccount('0x01')).rejects.toMatchObject({ name: 'ClosedError' })
    expect(older.base).toEqual({
      ...{ block: 150, blockHash: '0x15', timestamp: 0, firstBlock: 100, lastBlock: 300, lastTimestamp: 2 },
      snapshotReason: 'it is missing',
    })
    await expect(older.rpc('eth_call', [])).resolves.toEqual({ result: '0x07' })
    expect(worker.isTerminated).toBe(false)
  })

  it('rejects what is read during and after closing', async () => {
    const connection = await connect()
    const pending = connection.rpc('eth_call', [])
    connection.close()
    await expect(pending).rejects.toMatchObject({ name: 'ClosedError' })
    await expect(connection.rpc('eth_call', [])).rejects.toMatchObject({ name: 'ClosedError' })
  })

  it('says when the blocks in an error were, from their headers', async () => {
    const connection = await connect()
    const header = { result: { timestamp: '0x1000' } }
    answer = ({ op, args }) => {
      if (op === 'addressEntries') throw Object.assign(new Error('block 26600000 is not here'), { name: 'Missing' })
      if (args.method === 'eth_getBlockByNumber') return header
      const data = { name: 'Missing' }
      const message = 'no state at block 26600000'
      return { error: { code: args.params.length ? 3 : -32001, message, data } }
    }
    const time = formatTime(0x1000)
    await expect(connection.history.entries('0x01', null, 1)).rejects.toMatchObject({
      name: 'Missing',
      message: `block 26600000 (${time}) is not here`,
    })
    const { error } = (await connection.rpc('eth_call', [])) as any
    expect(error).toMatchObject({ code: -32001, message: `no state at block 26600000 (${time})` })
    // Of a revert it is the contract's own text
    const revert = (await connection.rpc('eth_call', [{}])) as any
    expect(revert.error.message).toBe('no state at block 26600000')
    await expect(connection.blockTime(200)).resolves.toBe(1)
    await expect(connection.blockTime(26600000)).resolves.toBe(0x1000)
    // Read once, and known for the state block and the newest one
    expect(worker.ops.filter((op) => op === 'rpc')).toHaveLength(3)
  })

  it('says when a block in the error of a transaction was, but not of a missing one', async () => {
    const connection = await connect()
    let name = 'VerifyError'
    answer = ({ op }) => {
      if (op === 'txAt') throw Object.assign(new Error('bad block 26600000'), { name })
      return { result: { timestamp: '0x1000' } }
    }
    const place = { block: 26600000, slot: 1 }
    await expect(connection.history.transaction(place)).rejects.toThrow(formatTime(0x1000))
    name = 'Missing'
    await expect(connection.history.transaction(place)).rejects.toThrow(/26600000$/)
  })

  it('says how far behind an account is that is more than a few minutes old', async () => {
    const connection = await connect()
    let behind = 60
    answer = () => ({ block: 99_999_999, timestamp: 1, behind, account: null, head: false, unchanged: false })
    expect(await connection.newestAccount('0x01')).toMatchObject({ behind: undefined, isFinal: true })
    behind = 7200
    expect(await connection.newestAccount('0x01')).toMatchObject({ behind: 7200 })
  })

  it('gives a place once that the index names twice', async () => {
    const connection = await connect()
    const at = (block: number, slot: number, roles: number) => ({ block, slot, roles, state: 'claim' })
    const entries = [at(9, 2, 0x08), at(9, 2, 0x01), at(9, 2, 0x04), at(9, 1, 0x08), at(8, 1, 0x08)]
    answer = () => ({ entries, more: true, indexFirst: 1, blocksFirst: 1 })
    const page = await connection.history.entries('0x01', null, 5)
    expect(page).toMatchObject({ entries: [at(9, 2, 0x0d), at(9, 1, 0x08), at(8, 1, 0x08)], more: true })
  })

  describe('a worker that stops', () => {
    let isStopped = false
    const onStuck = jest.fn()
    /** Also lets the promises in between go on */
    const wait = async (ms: number) => {
      for (let passed = 0; passed < ms; passed += _WATCH_DELAY) {
        jest.advanceTimersByTime(_WATCH_DELAY)
        for (let i = 0; i < 20; i++) await Promise.resolve()
      }
    }
    const setHidden = (isHidden: boolean) => jest.spyOn(document, 'hidden', 'get').mockReturnValue(isHidden)

    beforeEach(() => {
      isStopped = false
      onStuck.mockClear()
      // What is asked once it is ready stays without an answer, but whether it is there it does tell
      answer = (call) => {
        if (isStopped) return
        if (call.op === 'ping') throw new Error('unknown operation ping')
        return works(call)
      }
    })
    afterEach(() => {
      jest.useRealTimers()
      jest.restoreAllMocks()
    })

    const open = async () => {
      const connection = await connect({ onStuck })
      jest.useFakeTimers()
      return connection
    }

    it('is given up when it says nothing, and what was asked of it fails', async () => {
      const connection = await open()
      isStopped = true
      const pending = connection.rpc('eth_call', []).catch((e) => e)
      await wait(_SILENCE_LIMIT - _WATCH_DELAY)
      expect(worker.ops).toContain('ping')
      expect(onStuck).not.toHaveBeenCalled()
      await wait(_WATCH_DELAY)
      expect(onStuck).toHaveBeenCalledTimes(1)
      expect(worker.isTerminated).toBe(true)
      // As of one that was closed: another one takes over
      expect(await pending).toMatchObject({ name: 'ClosedError', message: expect.stringContaining('stopped') })
      await expect(connection.rpc('eth_call', [])).rejects.toThrow('stopped answering')
      await wait(_IDLE_LIMIT)
      expect(onStuck).toHaveBeenCalledTimes(1)
    })

    it('is left alone while it is only slow, and not for ever', async () => {
      const connection = await open()
      connection.rpc('eth_call', []).catch(() => {})
      await wait(_IDLE_LIMIT - _WATCH_DELAY)
      // A read of any call
      worker.emit({ type: 'event', name: 'activity' })
      await wait(_IDLE_LIMIT - _WATCH_DELAY)
      expect(onStuck).not.toHaveBeenCalled()
      await wait(_WATCH_DELAY)
      expect(onStuck).toHaveBeenCalledTimes(1)
    })

    it('has time to fail on one node while there is another', async () => {
      jest.useFakeTimers()
      answer = ({ op }) => {
        if (op === 'ping') throw new Error('unknown operation ping')
        return op === 'init' ? {} : undefined
      }
      const failed = jest.fn()
      connect({ onStuck }).catch(failed)
      await wait(_IDLE_LIMIT + _WATCH_DELAY)
      expect(failed).not.toHaveBeenCalled()

      connect({ onStuck, chosen: 'http://own' }).catch(failed)
      await wait(_IDLE_LIMIT + 2 * _WATCH_DELAY)
      expect(failed).toHaveBeenCalledTimes(1)
    })

    it('has time to load what it needs, and to wait for reads that Freedom Browser still makes', async () => {
      jest.useFakeTimers()
      const answerOthers = answer
      let init = { id: 0 }
      answer = (call) => {
        if (call.op !== 'init') return answerOthers(call)
        init = call
      }
      const [opened, failed] = [jest.fn(), jest.fn()]
      connect({ onStuck, chosen: 'http://own' }).then(opened, failed)
      await wait(2 * _IDLE_LIMIT)
      expect(failed).not.toHaveBeenCalled()
      worker.emit({ type: 'reply', id: init.id, ok: true, value: {} })
      await wait(4 * _WATCH_DELAY)
      expect(opened).toHaveBeenCalled()
      opened.mock.calls[0][0].close()

      nodeCandidates.mockReturnValue([
        { kind: 'freedom', why: '' },
        { kind: 'http', url: 'http://gateway', why: '' },
      ])
      let isLast = false
      answer = (call) => {
        if (call.op === 'ping') throw new Error('unknown operation ping')
        if (call.op === 'setFreedomBudget') return { msLeft: 0 }
        if (call.op === 'setNode') isLast = true
        if (call.op === 'init' || isLast) return call.op === 'init' ? {} : undefined
        throw new Error('no answer')
      }
      connect({ onStuck }).catch(failed)
      await wait(2 * _IDLE_LIMIT)
      expect(isLast).toBe(true)
      expect(failed).not.toHaveBeenCalled()
    })

    it('is not judged in the background, nor by the time that the whole page was stopped', async () => {
      const connection = await open()
      isStopped = true
      connection.rpc('eth_call', []).catch(() => {})
      const hidden = setHidden(true)
      await wait(2 * _SILENCE_LIMIT)
      hidden.mockReturnValue(false)
      jest.setSystemTime(Date.now() + 60 * 60_000)
      await wait(_WATCH_DELAY)
      expect(onStuck).not.toHaveBeenCalled()
      await wait(_SILENCE_LIMIT)
      expect(onStuck).toHaveBeenCalledTimes(1)
    })

    it('is not asked anything while nothing is asked of it', async () => {
      await open()
      const count = worker.ops.length
      isStopped = true
      await wait(_IDLE_LIMIT)
      expect(worker.ops).toHaveLength(count)
      expect(onStuck).not.toHaveBeenCalled()
    })

    it('fails to connect where it never starts, after a longer time', async () => {
      jest.useFakeTimers()
      isStopped = true
      let error: Error | undefined
      connect({ onStuck }).catch((e) => (error = e))
      await wait(_START_LIMIT - _WATCH_DELAY)
      expect(error).toBeUndefined()
      await wait(2 * _WATCH_DELAY)
      expect(error?.message).toContain('stopped answering')
    })

    it("lets Freedom Browser's own node take its time", async () => {
      nodeCandidates.mockReturnValue([{ kind: 'freedom', why: '' }])
      const answerOthers = answer
      answer = (call) => (call.op === 'setFreedomBudget' ? { msLeft: 0 } : answerOthers(call))
      const connection = await open()
      connection.rpc('eth_call', []).catch(() => {})
      await wait(2 * _IDLE_LIMIT)
      expect(onStuck).not.toHaveBeenCalled()
      await wait(_LONG_IDLE_LIMIT - 2 * _IDLE_LIMIT)
      expect(onStuck).toHaveBeenCalledTimes(1)
      connection.close()
    })
  })

  it('keeps answering after an error that comes later', async () => {
    const connection = await connect()
    worker.breakDown()
    answer = () => ({ result: '0x1' })
    await expect(connection.rpc('eth_call', [])).resolves.toEqual({ result: '0x1' })
  })

  it('tells a build that is too old, and tries no other node', async () => {
    answer = ({ op }) => {
      if (op === 'init') return {}
      throw Object.assign(new Error('the anchor is old'), { name: 'Stale' })
    }
    await expect(connect()).rejects.toMatchObject({ name: 'ExpiredError', expires: 1_799_204_951 })
    expect(worker.ops).toEqual(['init', 'catalog', 'newestLogBlock', 'stateBlock'])
  })

  it('leaves no notice of Freedom Browser behind when another node is used', async () => {
    nodeCandidates.mockReturnValue([{ kind: 'freedom', why: '' }, gateway])
    const budget = { type: 'event', name: 'budget', msLeft: 30 }
    const usage = {
      type: 'event',
      name: 'usage',
      requests: 3,
      bytes: 70,
      msLeft: 9,
      budget: { requests: 120, bytes: 9000 },
    }
    let bases = 0
    answer = (call) => {
      if (call.op === 'setFreedomBudget') return { msLeft: 30 }
      if (call.op !== 'stateBlock' || bases++) return works(call)
      worker.emit(budget)
      worker.emit(usage)
      return null
    }
    const seen: Array<FreedomSource | undefined> = []
    const usages: Array<FreedomUsage | undefined> = []
    const { node } = await connect({
      onFreedom: (source: FreedomSource | undefined) => seen.push(source),
      onFreedomUsage: (use: FreedomUsage | undefined) => usages.push(use),
    })
    expect(usages).toEqual([
      { reads: 3, maxReads: 120, bytes: 70, maxBytes: 9000, at: expect.any(Number), until: expect.any(Number) },
      undefined,
    ])
    expect(node).toBe('http://gateway')
    expect(seen.some((source) => source?.waitUntil)).toBe(true)

    const count = seen.length
    worker.emit(budget)
    worker.emit(usage)
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(seen).toHaveLength(count)
    expect(seen[count - 1]).toBeUndefined()
    expect(usages).toHaveLength(2)
  })
})
