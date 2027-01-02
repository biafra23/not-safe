import type * as DebugLogModule from '../debugLog'
import type * as ErrorsModule from '../errors'

type Loaded = typeof DebugLogModule & typeof ErrorsModule

const load = (search = ''): Loaded => {
  window.history.replaceState(null, '', `/${search}`)
  let loaded: Loaded | undefined
  jest.isolateModules(() => (loaded = { ...require('../debugLog'), ...require('../errors') }))
  return loaded!
}

describe('isDebug', () => {
  beforeEach(() => sessionStorage.clear())

  it('is off, and holds for the tab once asked for', () => {
    expect(load().isDebug()).toBe(false)
    expect(load('?debug=1').isDebug()).toBe(true)
    expect(load().isDebug()).toBe(true)
    expect(load('?debug=0').isDebug()).toBe(false)
    expect(load().isDebug()).toBe(false)
  })
})

describe('SwarmDebugLog', () => {
  const levels = ['debug', 'info', 'warn'] as const
  let spies: Record<(typeof levels)[number], jest.SpyInstance>

  beforeEach(() => {
    jest.useFakeTimers()
    const spy = (level: (typeof levels)[number]) => jest.spyOn(console, level).mockImplementation(() => {})
    spies = { debug: spy('debug'), info: spy('info'), warn: spy('warn') }
  })
  afterEach(() => {
    jest.useRealTimers()
    jest.restoreAllMocks()
  })
  const written = (level: (typeof levels)[number]) => spies[level].mock.calls.map(([text]) => text)

  it('has a line for each read, one for the group, and a summary', () => {
    const { SwarmDebugLog, getDebugLog, _GROUP_TIME, _SUMMARY_AFTER } = load()
    const debug = new SwarmDebugLog()
    const read = { t: 'read', source: 'http://node', kind: 'file' }
    debug.onEvent({
      name: 'debug',
      lines: [
        { ...read, address: 'aa', at: 0, ms: 100, bytes: 5 },
        // At the same time as the one before
        { ...read, address: 'bb', at: 50, ms: 100, bytes: null },
        { ...read, address: 'dd', at: 0, ms: 200, bytes: 1 },
        { ...read, address: 'cc', at: 1000, ms: 50, bytes: null, error: 'HTTP 500' },
      ],
    })
    expect(written('debug')).toEqual([
      '[swarm] read file aa from http://node: 100 ms, 5 bytes',
      '[swarm] read file bb from http://node: 100 ms, not there',
      '[swarm] read file dd from http://node: 200 ms, 1 bytes',
    ])
    expect(written('warn')).toEqual(['[swarm] read file cc from http://node: 50 ms, failed: HTTP 500'])
    jest.advanceTimersByTime(_GROUP_TIME)
    expect(written('info')[1]).toBe(
      '[swarm] 4 reads, 6 bytes, 1 not there, 1 failed from http://node, the longest 200 ms',
    )

    debug.onEvent({ name: 'activity', kept: 6 })
    // Of another worker, which counts anew
    new SwarmDebugLog().onEvent({ name: 'activity', kept: 1 })
    jest.advanceTimersByTime(_SUMMARY_AFTER)
    expect(written('info').slice(3)).toEqual([
      '[swarm] since the page was loaded: 4 reads, 6 bytes, 1 not there, 1 failed from http://node, in 250 ms',
      '[swarm] and 7 from what this browser keeps',
    ])
    expect(getDebugLog().split('\n')).toHaveLength(9)
  })

  it('names the blocks that the newest part of a history is read from, and what is not there is no warning', async () => {
    const { SwarmDebugLog } = load()
    const debug = new SwarmDebugLog()
    const above = { block: 26_000_000, hash: '0x1' }
    await debug.timed('headSince', { above, from: { block: 26_000_090, hash: '0x2' }, count: 16 }, Promise.resolve({}))
    await debug.timed('headSince', { above, from: null, count: 16 }, Promise.resolve({}))
    const lines = written('debug')
    expect(lines[0]).toMatch(/headSince above block 26,000,000 \(.+\) down from block 26,000,090 \(.+\): 0 ms$/)
    expect(lines[1]).toMatch(/headSince above block 26,000,000 \([^)]+\): 0 ms$/)

    for (const name of ['NotThere', 'NoDataset', 'TooFarBehind', 'BelowHead']) {
      const error = Object.assign(new Error('none'), { name })
      const entry = { block: 26_000_050, slot: 3 }
      await expect(debug.timed('entryTx', { address: '0x12', entry }, Promise.reject(error))).rejects.toBe(error)
      expect(written('info').pop()).toMatch(
        new RegExp(`entryTx 0x12 of block 26,000,050 \\(.+\\): 0 ms, ${name}: none$`),
      )
    }
    expect(written('warn')).toEqual([])
  })

  it('names the block with its time, and never the data of a call', async () => {
    const { SwarmDebugLog, getDebugLog } = load()
    const debug = new SwarmDebugLog()
    debug.setState(26_000_000, 1_790_000_000)
    const args = { method: 'eth_call', params: [{ to: '0x12', data: `0x6a761202${'5e'.repeat(65)}` }, 'latest'] }
    await debug.timed('rpc', args, Promise.resolve({ result: '0x' }))
    expect(written('debug')[0]).toMatch(
      /^\[swarm\] rpc eth_call 0x12 0x6a761202 at block 26,000,000 \(.*2026.*\): \d+ ms$/,
    )

    const error = Object.assign(new Error('trapped'), { name: 'RuntimeError', stack: 'RuntimeError: trapped\n at evm' })
    await expect(debug.timed('txAt', { number: 26_000_001, index: 0 }, Promise.reject(error))).rejects.toBe(error)
    expect(written('warn')[0]).toMatch(/txAt block 26,000,001 \(about .*2026.*\): .*RuntimeError: trapped\n at evm$/)
    debug.onEvent({ name: 'debug', lines: [{ t: 'wasm', call: 'evm_call', ms: 60, error: 'no' }] })
    expect(written('warn')[1]).toMatch(/wasm evm_call: 60 ms, the state is at block 26,000,000 \(.*\), error: no/)
    expect(getDebugLog()).not.toContain('5e5e')
  })

  it('never has what is signed, nor a signed transaction', async () => {
    const { SwarmDebugLog, getDebugLog } = load()
    const debug = new SwarmDebugLog()
    const secret = `0x${'5e'.repeat(65)}`
    for (const method of ['eth_sendRawTransaction', 'personal_sign', 'eth_sign', 'anything']) {
      await debug.timed('rpc', { method, params: [secret, secret] }, Promise.resolve({ error: { message: 'no' } }))
    }
    expect(written('warn')[0]).toMatch(/rpc eth_sendRawTransaction: \d+ ms, error: no$/)
    expect(getDebugLog()).not.toContain('5e5e')
  })

  it('says which blocks and logs were asked for, and what was used instead', async () => {
    const { SwarmDebugLog } = load()
    const debug = new SwarmDebugLog()
    const rpc = (method: string, param: unknown) =>
      debug.timed('rpc', { method, params: [param] }, Promise.resolve({ result: null }))
    await rpc('eth_getBlockByNumber', '0x18cba80')
    await rpc('eth_getLogs', { address: '0x12', fromBlock: 26_000_000, toBlock: 'latest' })
    expect(written('debug')).toEqual([
      expect.stringMatching(/rpc eth_getBlockByNumber block 26,000,000 \(about .*\): /),
      expect.stringMatching(/rpc eth_getLogs 0x12 from block 26,000,000 \(about .*\) to latest: /),
    ])

    const missing = Object.assign(new Error('no catalog'), { name: 'Missing', stack: 'Missing: no catalog\n at read' })
    await debug.timed('catalog', {}, Promise.resolve({ used: false, error: missing }))
    await expect(debug.timed('txAt', {}, Promise.reject(missing))).rejects.toBe(missing)
    await debug.timed('ownsSafe', {}, Promise.resolve({ result: 'unproven', error: 'not found' }))
    expect(written('info').slice(1)).toEqual([
      expect.stringMatching(/catalog: \d+ ms, Missing: no catalog$/),
      expect.stringMatching(/txAt: \d+ ms, Missing: no catalog$/),
      expect.stringMatching(/ownsSafe: \d+ ms, not found$/),
    ])
  })

  it('does not fail a call whose arguments make no sense', async () => {
    const { SwarmDebugLog } = load()
    const debug = new SwarmDebugLog()
    for (const params of [[-1], [{ fromBlock: -1 }], [{ data: { slice: 1 } }], [null], 'x']) {
      for (const method of ['eth_getBlockByNumber', 'eth_getLogs']) {
        await expect(debug.timed('rpc', { method, params }, Promise.resolve('answer'))).resolves.toBe('answer')
      }
    }
    await debug.timed('rpc', { method: { toString: 1 }, params: [] }, Promise.resolve('answer'))
    await debug.timed('rpc', { method: 'eth_call', params: [{ to: '0x12', data: { slice: 1 } }] }, Promise.resolve(''))
    expect(written('debug').at(-1)).toMatch(/rpc eth_call \(with arguments that can not be shown\): /)
    await debug.timed('rpc', { method: 'eth_getBlockByNumber', params: ['0xfffffffffffff'] }, Promise.resolve(''))
    expect(written('debug').at(-1)).toMatch(/block 4,503,599,627,370,495: /)
    await expect(debug.timed('txAt', { number: -1 }, Promise.resolve('answer'))).resolves.toBe('answer')
  })

  it('takes a closed reader and the end of a wait for what they are', async () => {
    const { SwarmDebugLog, ClosedError, StuckError } = load()
    const debug = new SwarmDebugLog()
    const error = new ClosedError()
    debug.setState(26_000_000, 1_790_000_000)
    await expect(debug.timed('rpc', { method: 'eth_getLogs' }, Promise.reject(error))).rejects.toBe(error)
    expect(written('debug')[0]).toMatch(/rpc eth_getLogs: \d+ ms, The Swarm reader was closed$/)
    debug.onEvent({ name: 'budget', msLeft: 2000 })
    debug.onEvent({ name: 'budget', msLeft: 0 })
    expect(written('info').filter((text) => text.includes('wait'))).toHaveLength(1)
    debug.close(error)
    expect(written('warn')).toEqual([])

    // Not planned
    const stuck = new StuckError()
    await expect(debug.timed('rpc', { method: 'eth_getLogs' }, Promise.reject(stuck))).rejects.toBe(stuck)
    debug.close(stuck)
    expect(written('warn')).toEqual([
      expect.stringMatching(/rpc eth_getLogs: .* stopped answering$/),
      expect.stringMatching(/the reader ends: .* stopped answering$/),
    ])
  })

  it('keeps only the last lines', () => {
    const { SwarmDebugLog, getDebugLog, _MAX_LINES } = load()
    const debug = new SwarmDebugLog()
    for (let i = 0; i < 2 * _MAX_LINES; i++) debug.note(`line ${i}`)
    const lines = getDebugLog().split('\n')
    expect(lines).toHaveLength(_MAX_LINES)
    expect(lines[lines.length - 1]).toMatch(/line 9999$/)
  })
})
