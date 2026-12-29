import { RETRY_DELAYS } from '@/services/ethswarm/reader'
import { act, renderHook, waitFor } from '@/tests/test-utils'
import * as useChains from '@/hooks/useChains'
import * as useChainId from '@/hooks/useChainId'
import * as useSafeAddress from '@/hooks/useSafeAddress'
import * as useWallet from '@/hooks/wallets/useWallet'
import * as web3 from '@/hooks/wallets/web3'
import { connectSwarm, type SwarmConnection } from '@/services/ethswarm/client'
import { ExpiredError } from '@/services/ethswarm/errors'
import { SwarmProvider } from '@/services/ethswarm/provider'
import { getSwarmStatus, retrySwarm, setFreedomOnly, setReadFailure } from '@/services/ethswarm/status'
import { useAppDispatch } from '@/store'
import { setIPFS, setSwarmNode } from '@/store/settingsSlice'
import { useInitWeb3 } from '../useInitWeb3'
import { _MAX_RESTARTS, _RESTART_PAUSE, useInitSwarm } from '../useInitSwarm'

jest.mock('@/services/ethswarm/client', () => ({ connectSwarm: jest.fn() }))
const connectMock = connectSwarm as jest.MockedFunction<typeof connectSwarm>

const base = { block: 200, blockHash: '0x', timestamp: 1, firstBlock: 100, lastBlock: 200, lastTimestamp: 1 }
const connection = (rpc = jest.fn()): SwarmConnection => ({
  base,
  node: 'http://node',
  sources: { from: 'build', reason: 'this node does not have the catalog' },
  rpc,
  snapshotCall: jest.fn(),
  toSnapshot: jest.fn(),
  toNewest: jest.fn(),
  newestAccount: jest.fn(),
  history: { entries: jest.fn(), transaction: jest.fn(), reach: jest.fn() },
  blockTime: jest.fn(),
  ens: jest.fn(),
  ensAddress: jest.fn(),
  owners: { find: jest.fn(), check: jest.fn() },
  close: jest.fn(),
})

const setChain = (chainId: string) => {
  jest.spyOn(useChainId, 'default').mockReturnValue(chainId)
  jest.spyOn(useChains, 'useCurrentChain').mockReturnValue({ chainId, chainName: 'Test', shortName: 'test' } as any)
}

const useBoth = () => {
  useInitWeb3()
  useInitSwarm()
}

const settings = (env: object) => ({ initialReduxState: { settings: { env: { rpc: {}, ...env } } } as any })

describe('useInitSwarm', () => {
  const createReadOnly = jest.spyOn(web3, 'createWeb3ReadOnly')
  const createFromWallet = jest.spyOn(web3, 'createWeb3')

  beforeAll(() => {
    RETRY_DELAYS.fill(0)
  })

  beforeEach(() => {
    jest.clearAllMocks()
    localStorage.clear()
    connectMock.mockReset()
    jest.spyOn(useWallet, 'default').mockReturnValue({ chainId: '1', provider: { request: jest.fn() } } as any)
  })

  it('reads mainnet from Swarm, not through the saved RPC URL or the connected wallet', async () => {
    setChain('1')
    connectMock.mockResolvedValue(connection())

    const { unmount } = renderHook(useBoth, settings({ rpc: { '1': 'https://rpc.example' }, swarmNode: 'http://node' }))

    await waitFor(() => expect(web3.getWeb3ReadOnly()).toBeInstanceOf(SwarmProvider))
    expect(web3.getMultiWeb3ReadOnly()).toBe(web3.getWeb3ReadOnly())
    expect(connectMock).toHaveBeenCalledWith(expect.objectContaining({ chosen: 'http://node' }), expect.anything())
    expect(getSwarmStatus()).toMatchObject({ state: 'ready', base })
    expect(createReadOnly).not.toHaveBeenCalled()
    expect(createFromWallet).not.toHaveBeenCalled()

    unmount()
    expect(web3.getWeb3ReadOnly()).toBeUndefined()
    expect(getSwarmStatus()).toBeUndefined()
  })

  it('shows a failed connection, stays without a provider, and connects again on request', async () => {
    setChain('1')
    connectMock.mockRejectedValueOnce(new Error('no node')).mockResolvedValueOnce(connection())

    const { unmount } = renderHook(useBoth, settings({}))

    await waitFor(() => expect(getSwarmStatus()).toEqual({ state: 'error', message: 'no node' }))
    expect(web3.getWeb3ReadOnly()).toBeUndefined()

    act(() => retrySwarm())
    await waitFor(() => expect(getSwarmStatus()?.state).toBe('ready'))
    unmount()
  })

  it('starts what reads from Swarm again once it stopped answering, but not again and again while it connects', async () => {
    setChain('1')
    connectMock.mockResolvedValueOnce(connection()).mockReturnValueOnce(new Promise(() => {}))
    const { unmount } = renderHook(useBoth, settings({}))
    await waitFor(() => expect(getSwarmStatus()?.state).toBe('ready'))

    act(() => connectMock.mock.calls[0][0].onStuck?.())
    await waitFor(() => expect(connectMock).toHaveBeenCalledTimes(2))
    expect(connectMock.mock.calls[0][1].aborted).toBe(true)
    expect(getSwarmStatus()).toEqual({ state: 'connecting', isRestart: true })

    // One that was replaced has no say, and the new one fails by itself
    act(() => connectMock.mock.calls.forEach(([options]) => options.onStuck?.()))
    expect(connectMock).toHaveBeenCalledTimes(2)
    unmount()
  })

  it('stops starting it again where it stops again and again, until the user does', async () => {
    setChain('1')
    connectMock.mockResolvedValue(connection())
    const { unmount } = renderHook(useBoth, settings({}))
    for (let i = 0; i <= _MAX_RESTARTS; i++) {
      await waitFor(() => expect(getSwarmStatus()?.state).toBe('ready'))
      expect(connectMock).toHaveBeenCalledTimes(i + 1)
      act(() => connectMock.mock.calls[i][0].onStuck?.())
    }
    expect(connectMock).toHaveBeenCalledTimes(_MAX_RESTARTS + 1)
    expect(getSwarmStatus()).toMatchObject({ state: 'error', message: expect.stringContaining('stopped answering') })
    // Another try of the user has all of them again, and so has one that ran for long
    act(() => retrySwarm())
    const now = Date.now()
    for (let i = 1; i <= _MAX_RESTARTS + 2; i++) {
      await waitFor(() => expect(getSwarmStatus()?.state).toBe('ready'))
      if (i > _MAX_RESTARTS) jest.spyOn(Date, 'now').mockReturnValue(now + i * 3_600_000)
      act(() => connectMock.mock.calls[_MAX_RESTARTS + i][0].onStuck?.())
      expect(getSwarmStatus()?.state).toBe('connecting')
    }
    jest.spyOn(Date, 'now').mockRestore()
    unmount()
  })

  it('starts it again each time where the device stops it in the background', async () => {
    setChain('1')
    connectMock.mockResolvedValue(connection())
    const { unmount } = renderHook(useBoth, settings({}))
    const hidden = jest.spyOn(document, 'hidden', 'get')
    const show = (isShown: boolean) => {
      hidden.mockReturnValue(!isShown)
      document.dispatchEvent(new Event('visibilitychange'))
    }
    for (let i = 0; i <= _MAX_RESTARTS + 1; i++) {
      await waitFor(() => expect(getSwarmStatus()?.state).toBe('ready'))
      show(false)
      show(true)
      act(() => connectMock.mock.calls[i][0].onStuck?.())
      expect(getSwarmStatus()?.state).toBe('connecting')
    }
    hidden.mockRestore()
    unmount()
  })

  it('tries again by itself where one that it started again cannot connect, but not for ever', async () => {
    setChain('1')
    connectMock.mockResolvedValueOnce(connection()).mockRejectedValue(new Error('no connection yet'))
    const { unmount } = renderHook(useBoth, settings({}))
    await waitFor(() => expect(getSwarmStatus()?.state).toBe('ready'))
    jest.useFakeTimers()
    act(() => connectMock.mock.calls[0][0].onStuck?.())
    for (let i = 1; i < _MAX_RESTARTS; i++) {
      await act(() => jest.advanceTimersByTimeAsync(_RESTART_PAUSE))
      expect(connectMock).toHaveBeenCalledTimes(i + 2)
    }
    await act(() => jest.advanceTimersByTimeAsync(10 * _RESTART_PAUSE))
    expect(connectMock).toHaveBeenCalledTimes(_MAX_RESTARTS + 1)
    expect(getSwarmStatus()).toMatchObject({ state: 'error', message: 'no connection yet' })
    jest.useRealTimers()
    unmount()
  })

  it("connects again when the user chooses Freedom Browser's own node", async () => {
    setChain('1')
    connectMock.mockResolvedValue(connection())
    const { unmount } = renderHook(useBoth, settings({}))
    await waitFor(() => expect(getSwarmStatus()?.state).toBe('ready'))
    expect(connectMock.mock.calls[0][0].freedomOnly).toBe(false)

    act(() => setFreedomOnly(true))
    await waitFor(() => expect(connectMock).toHaveBeenCalledTimes(2))
    expect(connectMock.mock.calls[0][1].aborted).toBe(true)
    expect(connectMock.mock.calls[1][0].freedomOnly).toBe(true)
    unmount()
    setFreedomOnly(false)
  })

  it("reads from another node of the settings instead of Freedom Browser's own one", async () => {
    setChain('1')
    connectMock.mockResolvedValue(connection())
    const { result, unmount } = renderHook(() => {
      useBoth()
      return useAppDispatch()
    }, settings({ swarmNode: 'http://old' }))
    await waitFor(() => expect(getSwarmStatus()?.state).toBe('ready'))
    act(() => setFreedomOnly(true))
    const last = () => connectMock.mock.calls.at(-1)![0]
    await waitFor(() => expect(last().freedomOnly).toBe(true))

    // Another setting says nothing of the node
    act(() => void result.current(setIPFS('https://ipfs.example')))
    expect(last().freedomOnly).toBe(true)

    act(() => void result.current(setSwarmNode('http://new')))
    await waitFor(() => expect(last()).toMatchObject({ chosen: 'http://new', freedomOnly: false }))
    unmount()
    setFreedomOnly(false)
  })

  it('lists a failed read until it succeeds', async () => {
    setChain('1')
    const rpc = jest.fn().mockResolvedValue({ result: '0x01' })
    // The first try and every retry
    for (let i = 0; i <= RETRY_DELAYS.length; i++) {
      rpc.mockResolvedValueOnce({ error: { code: -32001, message: 'missing' } })
    }
    connectMock.mockResolvedValue(connection(rpc))

    const { unmount } = renderHook(useBoth, settings({}))
    await waitFor(() => expect(web3.getWeb3ReadOnly()).toBeDefined())

    await act(async () => {
      await web3
        .getWeb3ReadOnly()!
        .send('eth_getCode', ['0x1'])
        .catch(() => {})
    })
    expect(getSwarmStatus()).toMatchObject({ failures: { '["eth_getCode",["0x1"]]': { message: 'missing' } } })

    await act(async () => {
      await web3.getWeb3ReadOnly()!.send('eth_getCode', ['0x1'])
    })
    expect(getSwarmStatus()).toMatchObject({ failures: {} })
    unmount()
  })

  it('takes all state from the older block once a value of the Safe is missing at the newer one', async () => {
    setChain('1')
    const SAFE = `0x${'5a'.repeat(20)}`
    const safeAddress = jest.spyOn(useSafeAddress, 'default').mockReturnValue(SAFE)
    const missing = (name: string) => ({ error: { code: -32001, message: 'not there', data: { name } } })
    const rpc = jest.fn()
    const snapshot = { block: 150, timestamp: 0 }
    const newer = { ...connection(rpc), base: { ...base, snapshot } }
    const older = connection(jest.fn().mockResolvedValue({ result: '0x02' }))
    let answer = (_: SwarmConnection) => {}
    ;(newer.toSnapshot as jest.Mock).mockReturnValue(new Promise((resolve) => (answer = resolve)))
    connectMock.mockResolvedValue(newer)

    const { unmount } = renderHook(useBoth, settings({}))
    await waitFor(() => expect(web3.getWeb3ReadOnly()).toBeDefined())
    const provider = web3.getWeb3ReadOnly() as SwarmProvider
    const ask = (from: SwarmProvider) => act(() => from.send('eth_getCode', [SAFE]).catch(() => {}) as Promise<void>)

    // Of the node, not of its data
    rpc.mockResolvedValue(missing('TimeoutError'))
    await ask(provider)
    rpc.mockResolvedValue(missing('Missing'))
    // Of an address in a form
    await act(() => provider.send('eth_getCode', ['0x1']).catch(() => {}) as Promise<void>)
    // For a Safe App, or a price
    await ask(provider.createForSafeApps())
    await act(() => provider.tryCall('0x01', '0x').then(undefined, () => undefined) as Promise<undefined>)
    expect(newer.toSnapshot).not.toHaveBeenCalled()
    expect(web3.getWeb3ReadOnly()).toBe(provider)

    await ask(provider)
    await ask(provider)
    expect(newer.toSnapshot).toHaveBeenCalledTimes(1)
    expect((newer.toSnapshot as jest.Mock).mock.calls[0][0]).toContain('eth_getCode: not there')
    // Nothing of the newer block meanwhile
    expect(web3.getWeb3ReadOnly()).toBeUndefined()
    expect(getSwarmStatus()).toEqual({ state: 'connecting' })

    await act(async () => answer({ ...older, base: { ...base, block: 150, snapshotReason: 'why' } }))
    expect(getSwarmStatus()).toMatchObject({
      state: 'ready',
      base: { block: 150, snapshotReason: 'why' },
      failures: {},
    })
    expect(web3.getWeb3ReadOnly()).not.toBe(provider)
    expect(await web3.getWeb3ReadOnly()!.send('eth_getCode', [SAFE])).toBe('0x02')
    unmount()
    safeAddress.mockRestore()
  })

  it('forgets the failed reads when another Safe opens, and cuts long messages', async () => {
    setChain('1')
    connectMock.mockResolvedValue(connection())
    const address = jest.spyOn(useSafeAddress, 'default').mockReturnValue('0x01')
    const { rerender, unmount } = renderHook(useBoth, settings({}))
    await waitFor(() => expect(getSwarmStatus()?.state).toBe('ready'))

    act(() => setReadFailure('a', { method: 'eth_call', message: 'x'.repeat(1_000) }))
    rerender()
    expect(getSwarmStatus()).toMatchObject({ failures: { a: { message: `${'x'.repeat(200)}…` } } })

    address.mockReturnValue('0x02')
    rerender()
    expect(getSwarmStatus()).toMatchObject({ state: 'ready', failures: {} })
    unmount()
    address.mockRestore()
  })

  it('tells a copy that is too old from other failures', async () => {
    setChain('1')
    connectMock.mockRejectedValue(new ExpiredError(1_799_204_951, 'old'))
    const { unmount } = renderHook(useBoth, settings({}))
    await waitFor(() => expect(getSwarmStatus()).toMatchObject({ state: 'error', expired: 1_799_204_951 }))
    unmount()
  })

  it('leaves other networks alone', () => {
    setChain('100')
    const { unmount } = renderHook(useBoth, settings({ rpc: { '100': 'http://localhost:1' } }))

    expect(connectMock).not.toHaveBeenCalled()
    expect(getSwarmStatus()).toBeUndefined()
    expect(createReadOnly).toHaveBeenCalledWith('http://localhost:1')
    unmount()
  })
})
