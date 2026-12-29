import { Contract } from 'ethers'
import type { EnsLookup, NameAddress, NewestAccount, RpcAnswer, SwarmBase } from '../client'
import { ClosedError } from '../errors'
import { formatBlockTime } from '../format'
import { MAX_NAME_AGE, OLD_ADDRESS, SwarmProvider } from '../provider'
import { HALTED_DELAY, NAMES_WAIT, NO_ANSWER, RETRY_DELAYS, SwarmReader, SwarmReadError } from '../reader'

const base = { block: 200, blockHash: '0x', timestamp: 1, firstBlock: 100, lastBlock: 200, lastTimestamp: 1 }
const ADDRESS = '0x0000000000000000000000000000000000000001'

const setup = (
  answer: (method: string, params: unknown[]) => RpcAnswer | Promise<RpcAnswer>,
  ens: (lookup: EnsLookup) => Promise<string | undefined> = jest.fn(),
) => {
  const rpc = jest.fn(async (method: string, params: unknown[]) => answer(method, params))
  const onFailure = jest.fn()
  return {
    rpc,
    onFailure,
    provider: new SwarmProvider(new SwarmReader({ rpc, base, newestAccount: jest.fn(), ens }, onFailure)),
  }
}

describe('SwarmReader', () => {
  it('asks again for a newer account only where there was none near the head', async () => {
    const newestAccount = jest
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ block: 201, behind: 7200 })
      .mockResolvedValue({ block: 202 })
    const reader = new SwarmReader({ rpc: jest.fn(), base, newestAccount, ens: jest.fn() })
    expect(await reader.newestAccount(ADDRESS)).toBeUndefined()
    expect(await reader.newestAccount(ADDRESS)).toEqual({ block: 201, behind: 7200 })
    expect(await reader.newestAccount(ADDRESS)).toEqual({ block: 202 })
    expect(await reader.newestAccount(ADDRESS)).toEqual({ block: 202 })
    expect(newestAccount).toHaveBeenCalledTimes(3)
  })

  it('keeps a proven account of a final block when a later read has none, but no other', async () => {
    const older = { block: 201, behind: 9000, isFinal: true }
    const newer = { block: 210, behind: 7200, isFinal: true }
    const answers = [newer, undefined, older, new Error('timeout'), { block: 220, behind: 400, isFinal: false }, newer]
    const newestAccount = jest.fn(async () => {
      const answer = answers.shift()
      if (answer instanceof Error) throw answer
      return answer as NewestAccount | undefined
    })
    const reader = new SwarmReader({ rpc: jest.fn(), base, newestAccount, ens: jest.fn() })
    const blocks = []
    while (answers.length) blocks.push((await reader.newestAccount(ADDRESS))?.block)
    expect(blocks).toEqual([210, 210, 210, 210, 220, 210])
  })
})

describe('SwarmReader.hadNone', () => {
  const snapshot = { block: 150, timestamp: 0 }
  const make = (snapshotCall: jest.Mock, more = {}) =>
    new SwarmReader({
      rpc: jest.fn(),
      base: { ...base, ...more },
      newestAccount: jest.fn(),
      ens: jest.fn(),
      snapshotCall,
    })

  it('is sure only of a balance of zero at the older block', async () => {
    const call = jest.fn(async () => `0x${'0'.repeat(64)}`)
    expect(await make(call, { snapshot }).hadNone('0xAB', ADDRESS)).toBe(true)
    expect(call).toHaveBeenCalledWith('0xab', `0x70a08231${ADDRESS.slice(2).padStart(64, '0')}`)
    for (const answer of ['0x', `0x${'1'.padStart(64, '0')}`]) {
      expect(await make(jest.fn().mockResolvedValue(answer), { snapshot }).hadNone('0xAB', ADDRESS)).toBe(false)
    }
    expect(await make(jest.fn().mockRejectedValue(new Error('no')), { snapshot }).hadNone('0xAB', ADDRESS)).toBe(false)
  })

  it('is not asked where all state is from that block anyway', async () => {
    const call = jest.fn()
    expect(await make(call).hadNone('0xAB', ADDRESS)).toBe(false)
    expect(call).not.toHaveBeenCalled()
  })
})

describe('SwarmProvider for the open Safe', () => {
  beforeAll(() => {
    RETRY_DELAYS.fill(0)
  })

  it('counts what the Safe uses as needed, and no other contract', async () => {
    const [implementation, handler, token, other] = ['11', '22', '33', 'ab'].map((byte) => `0x${byte.repeat(20)}`)
    const word = (address: string) => `0x${address.slice(2).padStart(64, '0')}`
    const results: Record<string, string> = { '0x0': word(implementation), '0x1': word(handler) }
    const onStateMissing = jest.fn()
    const rpc = jest.fn(async (method: string, [target, slot]: any[]) => {
      if (target === ADDRESS && results[slot]) return { result: results[slot] }
      if (target.data?.includes(ADDRESS.slice(2))) return { result: word(token) }
      return { error: { code: -32001, message: 'not here', data: { name: 'Missing' } } }
    })
    const source = {
      ...{ rpc: rpc as any, newestAccount: jest.fn(), ens: jest.fn() },
      base: { ...base, snapshot: { block: 1, timestamp: 1 } },
    }
    let open = ADDRESS
    const provider = new SwarmProvider(new SwarmReader(source, undefined, undefined, onStateMissing), () => open)
    const read = (to: string) => provider.send('eth_call', [{ to, data: '0x95d89b41' }, 'latest']).catch(() => {})
    const slot = (of: string) => provider.send('eth_getStorageAt', [of, '0x5', 'latest']).catch(() => {})

    // A token typed into a form
    await read(other)
    await slot(other)
    await read(implementation)
    expect(onStateMissing).not.toHaveBeenCalled()

    await provider.send('eth_getStorageAt', [ADDRESS, '0x0', 'latest'])
    await provider.send('eth_getStorageAt', [ADDRESS, '0x1', 'latest'])
    // As the tokens of its spending limits
    await provider.send('eth_call', [{ to: other, data: `0x01${ADDRESS.slice(2)}` }, 'latest'])
    await read(other)
    expect(onStateMissing).not.toHaveBeenCalled()
    for (const [i, needed] of [implementation, handler, token].entries()) {
      await read(needed)
      expect(onStateMissing).toHaveBeenCalledTimes(i + 1)
    }
    await slot(implementation)
    expect(onStateMissing).toHaveBeenCalledTimes(4)

    // Those of another Safe, and any while a Safe is being added
    open = other
    await read(implementation)
    expect(onStateMissing).toHaveBeenCalledTimes(4)
    open = ''
    await read(implementation)
    expect(onStateMissing).toHaveBeenCalledTimes(5)
  })

  it('has the state replaced only where something is missing that a Safe can need', async () => {
    const onStateMissing = jest.fn()
    const rpc = jest.fn(async () => ({ error: { code: -32001, message: 'not here', data: { name: 'Missing' } } }))
    const source = {
      rpc,
      base: { ...base, snapshot: { block: 1, timestamp: 1 } },
      newestAccount: jest.fn(),
      ens: jest.fn(),
    }
    const reader = new SwarmReader(source, undefined, undefined, onStateMissing)
    const provider = new SwarmProvider(reader, () => ADDRESS)
    const other = `0x${'ab'.repeat(20)}`

    await provider.send('eth_getCode', [other, 'latest']).catch(() => {})
    await provider.send('eth_getBalance', [other, 'latest']).catch(() => {})
    expect(onStateMissing).not.toHaveBeenCalled()
    await provider.send('eth_call', [{ to: other, data: `0x70a08231${ADDRESS.slice(2)}` }, 'latest']).catch(() => {})
    expect(onStateMissing).toHaveBeenCalledTimes(1)
    await provider.send('eth_call', [{ to: ADDRESS, data: '0x01' }, 'latest']).catch(() => {})
    await provider.send('eth_getCode', [ADDRESS, 'latest']).catch(() => {})
    expect(onStateMissing).toHaveBeenCalledTimes(3)
  })
})

describe('SwarmProvider', () => {
  const originalFetch = global.fetch
  const fetchMock = jest.fn()

  beforeAll(() => {
    RETRY_DELAYS.fill(0)
  })

  beforeEach(() => {
    fetchMock.mockReset()
    global.fetch = fetchMock
  })

  afterAll(() => {
    global.fetch = originalFetch
  })

  it('answers through the reader and sends nothing over the network', async () => {
    const { rpc, provider } = setup((method) => ({ result: method === 'eth_getBalance' ? '0x2a' : '0x1' }))

    expect((await provider.getNetwork()).chainId).toBe(1)
    expect((await provider.getBalance(ADDRESS)).toNumber()).toBe(42)
    expect(rpc).toHaveBeenCalledWith('eth_getBalance', [ADDRESS, 'latest'])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('reads the same thing only once', async () => {
    const { rpc, provider } = setup(() => ({ result: '0x01' }))

    await Promise.all([provider.send('eth_getCode', [ADDRESS]), provider.send('eth_getCode', [ADDRESS])])
    await provider.send('eth_getCode', [ADDRESS])

    expect(rpc).toHaveBeenCalledTimes(1)
  })

  it('asks again after a read that failed for want of data, and clears the failure', async () => {
    let isMissing = true
    const { rpc, onFailure, provider } = setup(() =>
      isMissing ? { error: { code: -32001, message: 'chunk not found' } } : { result: '0x01' },
    )
    const key = JSON.stringify(['eth_getCode', [ADDRESS]])

    await expect(provider.send('eth_getCode', [ADDRESS])).rejects.toThrow('chunk not found')
    expect(onFailure).toHaveBeenLastCalledWith(key, { method: 'eth_getCode', message: 'chunk not found' })

    isMissing = false
    await expect(provider.send('eth_getCode', [ADDRESS])).resolves.toBe('0x01')
    expect(rpc).toHaveBeenCalledTimes(RETRY_DELAYS.length + 2)
    expect(onFailure).toHaveBeenLastCalledWith(key, undefined)
  })

  it('does not count a dropped request that works when repeated', async () => {
    let calls = 0
    const { onFailure, provider } = setup(() =>
      calls++ === 0 ? { error: { code: -32000, message: 'Failed to fetch' } } : { result: '0x01' },
    )

    await expect(provider.send('eth_getCode', [ADDRESS])).resolves.toBe('0x01')
    expect(onFailure).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ method: 'eth_getCode' }))
  })

  it('records a reader that breaks down as a failed read', async () => {
    const { onFailure, provider } = setup(() => Promise.reject(new Error('closed')))

    await expect(provider.send('eth_getCode', [ADDRESS])).rejects.toThrow('closed')
    expect(onFailure).toHaveBeenLastCalledWith(expect.anything(), { method: 'eth_getCode', message: 'closed' })
  })

  it('does not ask a closed reader again, nor report it', async () => {
    const { rpc, onFailure, provider } = setup(() => Promise.reject(new ClosedError()))

    await expect(provider.send('eth_getCode', [ADDRESS])).rejects.toThrow('closed')
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(onFailure).not.toHaveBeenCalled()
  })

  it('reports a kept failure again to whoever asks again', async () => {
    const { rpc, onFailure, provider } = setup(() => ({ error: { code: -32602, message: 'not an address' } }))

    await expect(provider.send('eth_getCode', ['x'])).rejects.toThrow('not an address')
    await expect(provider.send('eth_getCode', ['x'])).rejects.toThrow('not an address')
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(onFailure).toHaveBeenCalledTimes(2)
  })

  it('gives Safe Apps a reader that reports no failures and keeps a limited number of answers', async () => {
    const { rpc, onFailure, provider } = setup((method) =>
      method === 'eth_getCode' ? { result: '0x01' } : { error: { code: -32602, message: 'not an address: "text"' } },
    )
    const forApps = provider.createForSafeApps()
    expect(forApps).toBeInstanceOf(SwarmProvider)

    await expect(forApps.send('eth_getBalance', ['text'])).rejects.toThrow('not an address')
    expect(onFailure).not.toHaveBeenCalled()

    rpc.mockClear()
    for (let i = 0; i <= 200; i++) await forApps.send('eth_getCode', [i])
    await forApps.send('eth_getCode', [200])
    expect(rpc).toHaveBeenCalledTimes(201)
    await forApps.send('eth_getCode', [0])
    expect(rpc).toHaveBeenCalledTimes(202)

    // Nor does an app fill what the wallet keeps
    await provider.send('eth_getCode', [200])
    expect(rpc).toHaveBeenCalledTimes(203)
  })

  it.each([
    ['a revert', 'eth_call', 3],
    ['an unsupported method', 'eth_gasPrice', -32601],
    ['too wide a range of logs', 'eth_getLogs', -32005],
  ])('keeps %s, and does not count it as a failed read', async (_, method, code) => {
    const { rpc, onFailure, provider } = setup(() => ({ error: { code, message: 'no', data: '0x' } }))

    await expect(provider.send(method, [])).rejects.toMatchObject({ code })
    await expect(provider.send(method, [])).rejects.toBeInstanceOf(SwarmReadError)
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(onFailure).not.toHaveBeenCalled()
  })

  it('keeps what a contract did wrong in a trial call, and reports nothing', async () => {
    const { rpc, onFailure, provider } = setup(() => ({ error: { code: -32000, message: 'invalid opcode' } }))
    await expect(provider.tryCall(ADDRESS, '0x01')).rejects.toThrow('invalid opcode')
    await expect(provider.tryCall(ADDRESS, '0x01')).rejects.toThrow('invalid opcode')
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(onFailure).not.toHaveBeenCalled()

    // The app's own read of the same is reported
    await expect(provider.send('eth_call', [{ to: ADDRESS, data: '0x01' }, 'latest'])).rejects.toThrow()
    expect(onFailure).toHaveBeenCalled()
  })

  it('runs a call that halts a few times, not at each poll, and keeps reporting it', async () => {
    jest.useFakeTimers()
    const { rpc, onFailure, provider } = setup(() => ({ error: { code: -32000, message: 'invalid opcode' } }))
    const send = () => provider.send('eth_call', [{ to: ADDRESS, data: '0x01' }, 'latest']).catch((e) => e.message)
    const first = send()
    await jest.advanceTimersByTimeAsync(10_000)
    expect(await first).toBe('invalid opcode')
    expect(await send()).toBe('invalid opcode')
    expect(rpc).toHaveBeenCalledTimes(1 + RETRY_DELAYS.length)
    expect(onFailure).toHaveBeenCalledTimes(2)

    // The cause may have been a read that went wrong
    await jest.advanceTimersByTimeAsync(HALTED_DELAY)
    rpc.mockReturnValue({ result: '0x2a' } as any)
    onFailure.mockClear()
    expect([await send(), await send()]).toEqual(['0x2a', '0x2a'])
    expect(onFailure.mock.calls).toEqual([[expect.anything(), undefined]])
    jest.useRealTimers()
  })

  it('makes a trial call again that failed for want of data', async () => {
    const { rpc, provider } = setup(() => ({ result: '0x2a' }))
    rpc.mockResolvedValueOnce({ error: { code: -32001, message: 'no chunk' } })
    await expect(provider.tryCall(ADDRESS, '0x01')).rejects.toThrow('no chunk')
    expect(await provider.tryCall(ADDRESS, '0x01')).toBe('0x2a')
  })

  it('gives ethers the reason of a revert', async () => {
    // Error("GS026")
    const data =
      '0x08c379a0' +
      '0000000000000000000000000000000000000000000000000000000000000020' +
      '0000000000000000000000000000000000000000000000000000000000000005' +
      '4753303236000000000000000000000000000000000000000000000000000000'
    const { provider } = setup(() => ({ error: { code: 3, message: 'execution reverted: GS026', data } }))

    const contract = new Contract(ADDRESS, ['function nonce() view returns (uint256)'], provider)
    await expect(contract.nonce()).rejects.toMatchObject({ code: 'CALL_EXCEPTION', reason: 'GS026' })
  })

  describe('ENS', () => {
    const noRpc = () => ({ error: { code: -32601, message: 'no' } })
    const wait = { ...NAMES_WAIT }

    beforeEach(() => {
      Object.assign(NAMES_WAIT, { step: 0, longest: 0 })
    })

    afterAll(() => {
      Object.assign(NAMES_WAIT, wait)
    })

    it('waits for the state that is being read, but not for ever', async () => {
      Object.assign(NAMES_WAIT, { step: 1, longest: 10_000 })
      const reads: Array<() => void> = []
      const rpc = () => new Promise<RpcAnswer>((resolve) => reads.push(() => resolve({ result: '0x1' })))
      const ens = jest.fn(async () => 'safe.eth')
      const { provider } = setup(rpc, ens)
      const later = () => new Promise((resolve) => setTimeout(resolve, 30))

      const balance = provider.send('eth_getBalance', [ADDRESS, 'latest'])
      const name = provider.lookupAddress(ADDRESS)
      await later()
      expect(ens).not.toHaveBeenCalled()

      reads.forEach((end) => end())
      await balance
      expect(await name).toBe('safe.eth')

      // Only the first ones wait
      provider.send('eth_getBalance', [`0x${'1'.repeat(40)}`, 'latest'])
      await provider.lookupAddress(`0x${'2'.repeat(40)}`)
      expect(ens).toHaveBeenCalledTimes(2)
    })

    it('does not wait where the start is long over', async () => {
      Object.assign(NAMES_WAIT, { step: 1, longest: 5 })
      const ens = jest.fn(async () => 'safe.eth')
      const { provider } = setup(() => new Promise<RpcAnswer>(() => {}), ens)
      await new Promise((resolve) => setTimeout(resolve, 20))

      Object.assign(NAMES_WAIT, { step: 60_000 })
      provider.send('eth_getBalance', [ADDRESS, 'latest'])
      expect(await provider.lookupAddress(ADDRESS)).toBe('safe.eth')
    })

    it('does not wait for the state longer than that', async () => {
      Object.assign(NAMES_WAIT, { step: 1, longest: 60 })
      const ens = jest.fn(async () => 'safe.eth')
      const { provider } = setup(() => new Promise<RpcAnswer>(() => {}), ens)

      provider.send('eth_getBalance', [ADDRESS, 'latest'])
      expect(await provider.lookupAddress(ADDRESS)).toBe('safe.eth')
    })

    it('looks addresses up through the reader, once each', async () => {
      const ens = jest.fn(async () => 'safe.eth')
      const { provider } = setup(noRpc, ens)

      expect(await provider.lookupAddress(ADDRESS)).toBe('safe.eth')
      expect(await provider.lookupAddress(ADDRESS)).toBe('safe.eth')
      expect(ens.mock.calls).toEqual([[{ address: ADDRESS }]])
    })

    it('does not look up what is an address already', async () => {
      const ens = jest.fn()
      const { provider } = setup(noRpc, ens)

      expect(await provider.resolveName(ADDRESS)).toBe(ADDRESS)
      expect(ens).not.toHaveBeenCalled()
    })

    describe('for the address of a name', () => {
      const now = () => Math.floor(Date.now() / 1000)
      const setupNames = (ensAddress: (name: string) => Promise<NameAddress>, own: Partial<SwarmBase> = {}) =>
        new SwarmProvider(
          new SwarmReader({
            rpc: jest.fn(),
            base: { ...base, timestamp: now(), ...own },
            newestAccount: jest.fn(),
            ens: jest.fn(),
            ensAddress,
          }),
        )

      it('asks with the normal form, each time anew, and says of which block it is', async () => {
        const at = { block: 7, timestamp: now() }
        const ensAddress = jest.fn(async () => ({ address: ADDRESS.toLowerCase(), ...at }))
        const provider = setupNames(ensAddress)
        await expect(provider.findAddress('Safe.eth')).resolves.toEqual({ address: ADDRESS, ...at })
        await expect(provider.resolveName('safe.eth')).resolves.toBe(ADDRESS)
        expect(ensAddress.mock.calls).toEqual([['safe.eth'], ['safe.eth']])
        ensAddress.mockResolvedValue({ address: null as any, ...at })
        await expect(provider.findAddress('safe.eth')).resolves.toEqual({ address: null, ...at })
      })

      it('shares a lookup that is still under way', async () => {
        const ensAddress = jest.fn(async (): Promise<NameAddress> => ({ address: ADDRESS, block: 7, timestamp: now() }))
        const provider = setupNames(ensAddress)
        await Promise.all(['safe.eth', 'Safe.eth', 'other.eth'].map((name) => provider.findAddress(name)))
        expect(ensAddress.mock.calls).toEqual([['safe.eth'], ['other.eth']])

        // One that takes long can be stuck, so another one is started beside it
        const clock = jest.spyOn(Date, 'now')
        const stuck = setupNames(ensAddress.mockReset().mockReturnValueOnce(new Promise(() => {})))
        void stuck.findAddress('safe.eth')
        const later = Date.now() + 60_000
        clock.mockReturnValue(later)
        ensAddress.mockResolvedValue({ address: ADDRESS, block: 7, timestamp: later / 1000 })
        await expect(stuck.findAddress('safe.eth')).resolves.toMatchObject({ address: ADDRESS })

        // Or it is slow, and still the first to answer
        let answer = (_: NameAddress) => {}
        const slow = setupNames(ensAddress.mockReset().mockReturnValueOnce(new Promise((done) => (answer = done))))
        void slow.findAddress('safe.eth')
        clock.mockReturnValue(later + 60_000)
        ensAddress.mockReturnValue(new Promise(() => {}))
        const second = slow.findAddress('safe.eth')
        answer({ address: ADDRESS, block: 8, timestamp: later / 1000 + 60 })
        await expect(second).resolves.toMatchObject({ block: 8 })
        expect(ensAddress).toHaveBeenCalledTimes(2)
        clock.mockRestore()
      })

      it('takes none of an old state', async () => {
        const timestamp = now() - MAX_NAME_AGE - 2
        const provider = setupNames(async () => ({ address: ADDRESS, block: 7, timestamp }))
        await expect(provider.findAddress('safe.eth')).rejects.toMatchObject({ name: OLD_ADDRESS })
      })

      it('reads nothing at an old state and asks for a newer one, where one can come', async () => {
        const timestamp = now() - MAX_NAME_AGE - 2
        const ensAddress = jest.fn()
        const provider = setupNames(ensAddress, { timestamp })
        provider.lookForNewest = jest.fn()
        await expect(provider.findAddress('safe.eth')).rejects.toMatchObject({ name: OLD_ADDRESS })
        expect(provider.lookForNewest).toHaveBeenCalledTimes(1)

        const ofSnapshot = setupNames(ensAddress, { timestamp, snapshotReason: 'limited' })
        ofSnapshot.lookForNewest = jest.fn()
        // With its day and time, and not as something to wait for
        await expect(ofSnapshot.findAddress('safe.eth')).rejects.toMatchObject({
          ...{ name: 'Error', message: expect.stringContaining(formatBlockTime(timestamp)) },
        })
        expect(ofSnapshot.lookForNewest).not.toHaveBeenCalled()
        expect(ensAddress).not.toHaveBeenCalled()
      })

      it.each(['EvmError', NO_ANSWER])('fails on %s, and tries again only where that can help', async (name) => {
        const ensAddress = jest.fn(async () => Promise.reject(Object.assign(new Error('no'), { name })))
        const provider = setupNames(ensAddress)
        await expect(provider.findAddress('safe.eth')).rejects.toThrow('no')
        expect(ensAddress).toHaveBeenCalledTimes(1)
        ensAddress.mockRejectedValue(new Error('timeout'))
        await expect(provider.findAddress('safe.eth')).rejects.toThrow('timeout')
        expect(ensAddress).toHaveBeenCalledTimes(2 + RETRY_DELAYS.length)
      })
    })

    it.each([undefined, 'Safe.eth', 'safe\u202e.eth', 's\u0430fe.eth', '\u0441\u043e\u0435.eth'])(
      'gives no name for %j',
      async (name) => {
        const { provider } = setup(noRpc, async () => name)

        expect(await provider.lookupAddress(ADDRESS)).toBeNull()
      },
    )

    it.each(['OverBudget', 'EvmError'])('takes %s as no name, once', async (name) => {
      const ens = jest.fn(() => Promise.reject(Object.assign(new Error('no'), { name })))
      const { provider, onFailure } = setup(noRpc, ens)

      expect(await provider.lookupAddress(ADDRESS)).toBeNull()
      expect(await provider.lookupAddress(ADDRESS)).toBeNull()
      expect(ens).toHaveBeenCalledTimes(1)
      expect(onFailure).not.toHaveBeenCalledWith(expect.anything(), expect.anything())
    })

    it('neither repeats nor counts a lookup on a closed reader', async () => {
      const ens = jest.fn(() => Promise.reject(new ClosedError()))
      const { provider, onFailure } = setup(noRpc, ens)

      await expect(provider.lookupAddress(ADDRESS)).rejects.toThrow(ClosedError)
      expect(ens).toHaveBeenCalledTimes(1)
      expect(onFailure).not.toHaveBeenCalled()
    })

    it('looks up again after a failed read', async () => {
      const ens = jest.fn(() => Promise.reject(new Error('chunk not found')))
      const { provider } = setup(noRpc, ens)

      await expect(provider.lookupAddress(ADDRESS)).rejects.toThrow('chunk not found')
      await expect(provider.lookupAddress(ADDRESS)).rejects.toThrow('chunk not found')
      expect(ens).toHaveBeenCalledTimes(2 * (RETRY_DELAYS.length + 1))
    })

    it('looks up a few at a time, the newest first', async () => {
      const running: Array<{ lookup: EnsLookup; end: () => void }> = []
      const ens = (lookup: EnsLookup) =>
        new Promise<undefined>((resolve) => running.push({ lookup, end: () => resolve(undefined) }))
      const { provider } = setup(noRpc, ens)
      const settle = () => new Promise((resolve) => setTimeout(resolve))

      const addresses = [1, 2, 3, 4].map((n) => `0x${n.toString().padStart(40, '0')}`)
      const names = addresses.slice(0, 3).map((address) => provider.lookupAddress(address))
      await settle()
      const all = [...names, provider.lookupAddress(addresses[3])]
      await settle()
      expect(running).toHaveLength(2)

      running[0].end()
      await settle()
      expect(running[2].lookup).toEqual({ address: addresses[3] })

      running[1].end()
      await settle()
      expect(running[3].lookup).toEqual({ address: addresses[2] })

      running.forEach(({ end }) => end())
      await expect(Promise.all(all)).resolves.toEqual([null, null, null, null])
    })
  })
})

describe('SwarmProvider at a newer block', () => {
  const TOKEN = `0x${'70'.repeat(20)}`
  const balanceOf = { to: TOKEN, data: `0x70a08231${ADDRESS.slice(2).padStart(64, '0')}` }
  const symbol = { to: TOKEN, data: '0x95d89b41' }
  const newer = { ...base, block: 210, blockHash: '0x10' }

  const make = () => {
    const state = { value: 'old', fails: '' }
    const rpc = jest.fn(async (method: string, params: unknown[]): Promise<RpcAnswer> => {
      if (state.fails && JSON.stringify(params).includes(state.fails)) {
        return { error: { code: -32001, message: 'not there' } }
      }
      return { result: state.value }
    })
    const reader = new SwarmReader({ rpc, base, newestAccount: jest.fn(), ens: jest.fn() })
    const open = { safe: ADDRESS }
    const provider = new SwarmProvider(reader, () => open.safe)
    return { state, rpc, provider, open }
  }

  beforeAll(() => {
    RETRY_DELAYS.fill(0)
  })

  it('has all of the Safe from the newer block at once, and the tokens later', async () => {
    const { state, rpc, provider } = make()
    const read = () =>
      Promise.all([
        provider.send('eth_getStorageAt', [ADDRESS, '0x5', 'latest']),
        provider.send('eth_call', [{ to: ADDRESS, data: '0xaffed0e0' }, 'latest']),
        provider.send('eth_call', [balanceOf, 'latest']),
        provider.send('eth_call', [symbol, 'latest']),
      ])
    expect(await read()).toEqual(['old', 'old', 'old', 'old'])

    state.value = 'new'
    const moving = provider.goToNewest(async () => newer)
    // Whoever asks meanwhile gets nothing of the newer block
    expect(await read()).toEqual(['old', 'old', 'old', 'old'])
    expect(provider.base).toBe(base)
    expect(await moving).toBe(true)
    expect(provider.base).toBe(newer)
    expect(provider.assetsBase).toBe(base)
    expect(await read()).toEqual(['new', 'new', 'old', 'old'])

    expect(await provider.readAssetsAgain()).toBe(true)
    expect(provider.assetsBase).toBe(newer)
    // The token's symbol stays
    expect(await read()).toEqual(['new', 'new', 'new', 'old'])
    expect(rpc).toHaveBeenCalledTimes(7)
  })

  it('stays at the block before where something of the Safe cannot be read at the newer one', async () => {
    const { state, provider } = make()
    const read = () =>
      Promise.all(['0x4', '0x5'].map((slot) => provider.send('eth_getStorageAt', [ADDRESS, slot, 'latest'])))
    await read()
    Object.assign(state, { value: 'new', fails: '0x5' })
    expect(await provider.goToNewest(async () => newer)).toBe(false)
    expect(provider.base).toBe(base)
    expect(await read()).toEqual(['old', 'old'])
  })

  it('gives Safe Apps nothing of a block before', async () => {
    const { state, provider } = make()
    const apps = provider.createForSafeApps()
    const read = () => apps.send('eth_call', [balanceOf, 'latest'])
    expect(await read()).toBe('old')
    state.value = 'new'
    await provider.goToNewest(async () => newer)
    expect(await read()).toBe('new')
    expect(apps.base).toBe(newer)
  })

  it('lets a first read of the Safe wait while it is between two blocks, and until a later try goes well', async () => {
    const { state, rpc, provider } = make()
    const read = (slot: string) => provider.send('eth_getStorageAt', [ADDRESS, slot, 'latest'])
    await read('0x5')
    Object.assign(state, { value: 'new', fails: '0x5' })
    expect(await provider.goToNewest(async () => newer)).toBe(false)

    rpc.mockClear()
    const answered = jest.fn()
    const reading = read('0x6').then(answered)
    // Of another account it is asked at once
    expect(await provider.send('eth_getStorageAt', [TOKEN, '0x6', 'latest'])).toBe('new')
    await expect(provider.goToNewest(() => Promise.reject(new Error('timeout')))).rejects.toThrow('timeout')
    expect(answered).not.toHaveBeenCalled()

    state.fails = ''
    expect(await provider.goToNewest(async () => newer)).toBe(true)
    await reading
    expect(answered).toHaveBeenCalledWith('new')
    expect(await read('0x5')).toBe('new')
  })

  it('lets what waits fail after a few tries, and at once where nothing goes on', async () => {
    const { state, provider, open } = make()
    const read = (slot: string) => provider.send('eth_getStorageAt', [ADDRESS, slot, 'latest'])
    await read('0x5')
    Object.assign(state, { value: 'new', fails: '0x5' })
    const answered = jest.fn()
    await provider.goToNewest(async () => newer)
    const reading = read('0x6').catch((e) => answered(e.message))
    await provider.goToNewest(async () => newer)
    expect(answered).not.toHaveBeenCalled()
    await expect(provider.goToNewest(() => Promise.reject(new Error('timeout')))).rejects.toThrow('timeout')
    await reading
    expect(answered).toHaveBeenCalledWith('this Swarm node does not have all of the Safe at the newest block')
    expect(await read('0x5')).toBe('old')

    // Until the next try starts
    await expect(read('0x7')).rejects.toThrow('this Swarm node does not have all')
    // Another one was not tried
    open.safe = TOKEN
    const ofOther = jest.fn()
    const other = provider.send('eth_getStorageAt', [TOKEN, '0x7', 'latest']).catch((e) => ofOther(e.name))
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(ofOther).not.toHaveBeenCalled()
    open.safe = ADDRESS
    provider.goToNewest(() => new Promise(() => {}))
    const next = read('0x8')
    provider.stop()
    await expect(next).rejects.toThrow(ClosedError)
    await other
    expect(ofOther).toHaveBeenCalledWith('ClosedError')
  })

  it('does not hold up reads where there is no newer block, or the search for one fails', async () => {
    const { provider } = make()
    const read = (slot: string) => provider.send('eth_getStorageAt', [ADDRESS, slot, 'latest'])
    expect(await provider.goToNewest(async () => undefined)).toBe(false)
    expect(await read('0x1')).toBe('old')
    await expect(provider.goToNewest(() => Promise.reject(new Error('timeout')))).rejects.toThrow('timeout')
    expect(await read('0x2')).toBe('old')
    expect(await provider.goToNewest(async () => ({ ...base, lastBlock: 220 }))).toBe(true)
    expect(provider.assetsBase.lastBlock).toBe(220)
    expect(await read('0x3')).toBe('old')
  })

  it('goes on with the tokens that can be read, and says of the others that they are older', async () => {
    const { state, provider } = make()
    const other = { ...balanceOf, to: `0x${'71'.repeat(20)}` }
    const read = (call: object) => provider.send('eth_call', [call, 'latest'])
    await Promise.all([read(balanceOf), read(other)])
    await provider.goToNewest(async () => newer)
    Object.assign(state, { value: 'new', fails: other.to })
    expect(await provider.readAssetsAgain()).toBe(true)
    expect(await Promise.all([read(balanceOf), read(other)])).toEqual(['new', 'old'])
    expect(provider.newestAssetsBase).toBe(newer)
    expect(provider.assetsBase).toBe(base)
    expect([balanceOf, other].map(({ to, data }) => provider.getBalanceBlock(to, data))).toEqual([
      newer.block,
      base.block,
    ])

    state.fails = ''
    expect(await provider.readAssetsAgain()).toBe(true)
    expect(await read(other)).toBe('new')
    expect(provider.assetsBase).toBe(newer)
    expect(provider.getBalanceBlock(other.to, other.data)).toBe(newer.block)

    state.fails = '0x70a08231'
    const later = { ...newer, block: newer.block + 10, blockHash: '0x11' }
    await provider.goToNewest(async () => later)
    expect(await provider.readAssetsAgain()).toBe(false)
    expect(provider.newestAssetsBase).toBe(later)
    expect(provider.getBalanceBlock(other.to, other.data)).toBe(newer.block)
  })

  it('reads a balance of nothing again only when it is asked for', async () => {
    const { state, rpc, provider } = make()
    state.value = `0x${'0'.repeat(64)}`
    await provider.send('eth_call', [balanceOf, 'latest'])
    await provider.goToNewest(async () => newer)
    rpc.mockClear()
    state.value = 'new'
    expect(await provider.readAssetsAgain()).toBe(true)
    expect(rpc).not.toHaveBeenCalled()
    expect(await provider.send('eth_call', [balanceOf, 'latest'])).toBe('new')
  })

  it('keeps nothing old of a Safe that is opened again during the move', async () => {
    const { state, provider, open } = make()
    const read = (safe: string) => provider.send('eth_getStorageAt', [safe, '0x5', 'latest'])
    await Promise.all([read(ADDRESS), read(TOKEN)])
    state.value = 'new'
    const moving = provider.goToNewest(async () => newer)
    open.safe = TOKEN
    expect(await moving).toBe(true)
    expect(await Promise.all([read(ADDRESS), read(TOKEN)])).toEqual(['new', 'new'])
  })

  it('does not go back to the snapshot for a balance that is missing after a move', async () => {
    const snapshot = { block: 150, timestamp: 0 }
    const onStateMissing = jest.fn()
    const rpc = jest.fn(
      async (): Promise<RpcAnswer> => ({ error: { code: -32001, message: 'not there', data: { name: 'Missing' } } }),
    )
    const reader = new SwarmReader(
      { rpc, base: { ...base, snapshot }, newestAccount: jest.fn(), ens: jest.fn() },
      undefined,
      undefined,
      onStateMissing,
    )
    const provider = new SwarmProvider(reader, () => ADDRESS)
    await provider.goToNewest(async () => ({ ...newer, snapshot }))
    await expect(provider.send('eth_call', [balanceOf, 'latest'])).rejects.toThrow('not there')
    expect(onStateMissing).not.toHaveBeenCalled()
    await expect(provider.send('eth_getStorageAt', [ADDRESS, '0x5', 'latest'])).rejects.toThrow('not there')
    expect(onStateMissing).toHaveBeenCalled()
  })

  it('goes back to the snapshot for a Safe that is looked for, also after a move', async () => {
    const snapshot = { block: 150, timestamp: 0 }
    const onStateMissing = jest.fn()
    const error = { code: -32001, message: 'not there', data: { name: 'Missing' } }
    const source = { rpc: jest.fn(async () => ({ error })), base: { ...base, snapshot }, newestAccount: jest.fn() }
    const reader = new SwarmReader({ ...source, ens: jest.fn() }, undefined, undefined, onStateMissing)
    const provider = new SwarmProvider(reader, () => undefined)
    await provider.goToNewest(async () => ({ ...newer, snapshot }))
    await expect(provider.send('eth_getStorageAt', [ADDRESS, '0x5', 'latest'])).rejects.toThrow('not there')
    expect(onStateMissing).toHaveBeenCalled()
  })

  it('keeps nothing of a Safe that was looked for before a move', async () => {
    const { state, provider, open } = make()
    open.safe = ''
    const read = () =>
      Promise.all([
        provider.send('eth_getStorageAt', [ADDRESS, '0x5', 'latest']),
        provider.send('eth_call', [{ to: ADDRESS, data: '0xaffed0e0' }, 'latest']),
      ])
    await read()
    state.value = 'new'
    await provider.goToNewest(async () => newer)
    expect(await read()).toEqual(['new', 'new'])
  })

  it('no longer reports a failure of an earlier block', async () => {
    const onFailure = jest.fn()
    const error = { code: -32001, message: 'not there' }
    const reader = new SwarmReader(
      { rpc: jest.fn(async () => ({ error })), base, newestAccount: jest.fn(), ens: jest.fn() },
      onFailure,
    )
    const provider = new SwarmProvider(reader, () => ADDRESS)
    await expect(provider.send('eth_getStorageAt', [TOKEN, '0x5', 'latest'])).rejects.toThrow('not there')
    const [key] = onFailure.mock.lastCall
    await provider.goToNewest(async () => newer)
    expect(onFailure).toHaveBeenLastCalledWith(key, undefined)
  })

  it('asks for the decimals again where there was no token yet', async () => {
    const { state, provider } = make()
    const read = () => provider.send('eth_call', [symbol, 'latest'])
    state.value = '0x'
    await read()
    await provider.goToNewest(async () => newer)
    await provider.readAssetsAgain()
    state.value = 'new'
    expect(await read()).toBe('new')
  })

  it('lets a Safe that was opened meanwhile hear that something of it is missing', async () => {
    const { state, provider } = make()
    let find = (_: typeof newer) => {}
    const moving = provider.goToNewest(() => new Promise((resolve) => (find = resolve)))
    const reading = provider.send('eth_getStorageAt', [ADDRESS, '0x5', 'latest'])
    state.fails = '0x5'
    find(newer)
    expect(await moving).toBe(true)
    await expect(reading).rejects.toThrow('not there')
  })

  it('runs a call that halts once at each block', async () => {
    const { rpc, provider } = make()
    rpc.mockResolvedValue({ error: { code: -32000, message: 'halted' } })
    const read = () => provider.tryCall(balanceOf.to, balanceOf.data).catch((e) => e.message)
    expect(await read()).toBe('halted')
    await provider.goToNewest(async () => newer)
    await provider.readAssetsAgain()
    expect(await read()).toBe('halted')
    expect(rpc).toHaveBeenCalledTimes(2)
  })

  it('keeps no late answer of the block before', async () => {
    const { state, rpc, provider } = make()
    let answer = (_: RpcAnswer) => {}
    rpc.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
    const late = provider.tryCall(balanceOf.to, balanceOf.data)
    state.value = 'new'
    await provider.goToNewest(async () => newer)
    await provider.readAssetsAgain()
    answer({ result: 'old' })
    expect(await late).toBe('old')
    expect(await provider.tryCall(balanceOf.to, balanceOf.data)).toBe('new')
  })

  it('forgets other accounts, names and what goes up to the latest block', async () => {
    const { state, provider } = make()
    const asked: Array<[string, unknown[]]> = [
      ['eth_getBalance', [TOKEN, 'latest']],
      ['eth_blockNumber', []],
      ['eth_getLogs', [{ address: TOKEN, fromBlock: '0x1', toBlock: 'latest' }]],
      ['eth_getLogs', [{ address: TOKEN, fromBlock: '0x1', toBlock: '0x2' }]],
      ['eth_getBlockByNumber', ['0x2', false]],
    ]
    const read = () => Promise.all(asked.map(([method, params]) => provider.send(method, params)))
    await read()
    state.value = 'new'
    await provider.goToNewest(async () => newer)
    expect(await read()).toEqual(['new', 'new', 'new', 'old', 'old'])
  })

  it('does not look up the name of an address again at a newer block', async () => {
    const ens = jest.fn(async () => 'some.eth')
    const reader = new SwarmReader({ rpc: jest.fn(), base, newestAccount: jest.fn(), ens })
    const provider = new SwarmProvider(reader, () => ADDRESS)
    const look = () => provider.lookupAddress(TOKEN)
    await look()
    await provider.goToNewest(async () => newer)
    await look()
    expect(ens).toHaveBeenCalledTimes(1)
  })
})
