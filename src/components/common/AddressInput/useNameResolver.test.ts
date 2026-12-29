import { act, renderHook } from '@/tests/test-utils'
import * as web3 from '@/hooks/wallets/web3'
import * as ens from '@/services/ens'
import { OLD_ADDRESS } from '@/services/ethswarm/provider'
import useNameResolver, { _TIME_LIMIT } from './useNameResolver'

const ADDRESS = `0x${'1'.repeat(40)}`

describe('useNameResolver', () => {
  const resolveName = jest.spyOn(ens, 'resolveName')
  const useProvider = jest.spyOn(web3, 'useWeb3ReadOnly')
  const toProvider = (chainId = 4) =>
    ({ getNetwork: async () => ({ chainId }) } as unknown as NonNullable<ReturnType<typeof web3.useWeb3ReadOnly>>)
  const provider = toProvider()

  const pass = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms))
  const setup = (value: string) =>
    renderHook(({ value, network = 'eth' }: { value: string; network?: string }) => useNameResolver(value, network), {
      initialProps: { value } as { value: string; network?: string },
    })

  beforeEach(() => {
    jest.useFakeTimers()
    resolveName.mockReset().mockResolvedValue({ address: ADDRESS })
    useProvider.mockReturnValue(provider)
  })
  afterAll(() => {
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  it.each(['safe.eth', 'safe.eth ', ' safe.eth', 'eth:safe.eth', 'ETH:safe.eth '])('finds "%s"', async (value) => {
    const { result } = setup(value)
    // From the start on, so that the field does not call it a wrong address
    expect(result.current).toMatchObject({ name: 'safe.eth', isResolving: true })
    await pass(600)
    expect(resolveName).toHaveBeenCalledWith(provider, 'safe.eth')
    expect(result.current).toMatchObject({
      ...{ isResolving: false, error: undefined, resolved: { name: 'safe.eth', address: ADDRESS } },
    })
  })

  it('keeps what it found, also with another connection and once the address is in the field', async () => {
    const { result, rerender } = setup('safe.eth')
    await pass(600)
    resolveName.mockResolvedValue({ address: `0x${'2'.repeat(40)}` })
    useProvider.mockReturnValue(toProvider())
    rerender({ value: 'safe.eth' })
    await pass(600)
    rerender({ value: ADDRESS })
    await pass(600)
    expect(resolveName).toHaveBeenCalledTimes(1)
    expect(result.current).toMatchObject({ name: '', isResolving: false, resolved: { address: ADDRESS } })
  })

  it('looks up again what is entered once more', async () => {
    const { result, rerender } = setup('safe.eth')
    await pass(600)
    expect(result.current.address).toBe(ADDRESS)
    rerender({ value: '' })
    const other = `0x${'2'.repeat(40)}`
    resolveName.mockResolvedValue({ address: other })
    rerender({ value: 'safe.eth' })
    expect(result.current).toMatchObject({ isResolving: true, address: undefined })
    await pass(600)
    expect(result.current.address).toBe(other)
  })

  it('asks no provider of the network before', async () => {
    useProvider.mockReturnValue(toProvider(1))
    const { result, rerender } = setup('safe.eth')
    await pass(600)
    expect(resolveName).not.toHaveBeenCalled()
    expect(result.current.isResolving).toBe(true)
    useProvider.mockReturnValue(provider)
    rerender({ value: 'safe.eth' })
    await pass(600)
    expect(result.current.address).toBe(ADDRESS)
  })

  it('asks no provider that does not say its network', async () => {
    const getNetwork = jest.fn(async () => ({ chainId: 4 })).mockRejectedValueOnce(new Error('timeout'))
    useProvider.mockReturnValue({ getNetwork } as unknown as typeof provider)
    const { result } = setup('safe.eth')
    await pass(600)
    expect(resolveName).not.toHaveBeenCalled()
    await pass(3_000)
    expect(result.current.address).toBe(ADDRESS)
  })

  it('says early that a node does not answer, or changed its network', async () => {
    const getNetwork = jest.fn(async () => Promise.reject(new Error('timeout')))
    useProvider.mockReturnValue({ getNetwork } as unknown as typeof provider)
    const { result } = setup('safe.eth')
    await pass(25_000)
    expect(result.current.reason).toBe('the node does not answer')

    const changed = Object.assign(new Error('underlying network changed'), { detectedNetwork: { chainId: 100 } })
    getNetwork.mockRejectedValue(changed)
    act(() => result.current.retry())
    await pass(25_000)
    expect(result.current.reason).toBe('the node is of network 100, not 4')
    expect(resolveName).not.toHaveBeenCalled()
  })

  it('forgets what it found on another network', async () => {
    const { result, rerender } = setup('safe.eth')
    await pass(600)
    resolveName.mockResolvedValue(undefined)
    rerender({ value: 'safe.eth', network: 'sep' })
    expect(result.current).toMatchObject({ isResolving: true, address: undefined, resolved: undefined })
    await pass(600)
    expect(result.current.error?.message).toBe('No address set for safe.eth')
  })

  it('says what is wrong, and tries again when asked to', async () => {
    resolveName.mockResolvedValueOnce(undefined)
    const { result } = setup('safe.eth')
    await pass(600)
    expect(result.current.error?.message).toBe('No address set for safe.eth')

    resolveName.mockRejectedValueOnce(new Error('timeout'))
    act(() => result.current.retry())
    expect(result.current).toMatchObject({ isResolving: true, error: undefined })
    await pass(600)
    expect(result.current).toMatchObject({ error: { message: 'Name lookup failed' }, reason: 'timeout' })

    act(() => result.current.retry())
    await pass(600)
    expect(result.current.resolved?.address).toBe(ADDRESS)
  })

  it('waits for a newer state, but not for ever', async () => {
    const old = Object.assign(new Error('only an old one is known'), { name: OLD_ADDRESS })
    resolveName.mockRejectedValueOnce(old)
    const { result, rerender } = setup('safe.eth')
    await pass(600)
    expect(result.current.isResolving).toBe(true)
    await pass(3_000)
    expect(result.current.resolved?.address).toBe(ADDRESS)

    resolveName.mockRejectedValue(old)
    rerender({ value: 'other.eth' })
    await pass(_TIME_LIMIT)
    expect(result.current).toMatchObject({
      isResolving: false,
      ...{ error: { message: 'Name lookup failed' }, reason: old.message },
    })
    const { length } = resolveName.mock.calls
    await pass(_TIME_LIMIT)
    expect(resolveName).toHaveBeenCalledTimes(length)
  })

  it('gives the reason at the end, not one from before', async () => {
    const old = Object.assign(new Error('only an old one is known'), { name: OLD_ADDRESS })
    resolveName.mockRejectedValueOnce(old).mockReturnValue(new Promise(() => {}))
    const { result } = setup('safe.eth')
    await pass(_TIME_LIMIT)
    expect(result.current.reason).toBe('it took too long')

    // Known early, and there may be a new one on its way first
    useProvider.mockReturnValue(toProvider(1))
    const { result: other } = setup('safe.eth')
    await pass(15_000)
    expect(other.current.isResolving).toBe(true)
    await pass(10_000)
    expect(other.current.reason).toBe('the node is of network 1, not 4')
  })

  it('gives up on an answer that does not come, and on a connection', async () => {
    resolveName.mockReturnValue(new Promise(() => {}))
    const { result } = setup('safe.eth')
    await pass(_TIME_LIMIT)
    expect(result.current).toMatchObject({ error: { message: 'Name lookup failed' }, reason: 'it took too long' })

    useProvider.mockReturnValue(undefined)
    const { result: offline } = setup('safe.eth')
    await pass(_TIME_LIMIT)
    expect(offline.current).toMatchObject({
      error: { message: 'Name lookup failed' },
      reason: 'not connected to the network',
    })
  })

  it('looks up nothing else', async () => {
    const { result } = setup(ADDRESS)
    await pass(600)
    expect(resolveName).not.toHaveBeenCalled()
    expect(result.current).toMatchObject({ name: '', isResolving: false, resolved: undefined })
  })
})
