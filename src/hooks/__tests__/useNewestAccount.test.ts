import { act, renderHook } from '@/tests/test-utils'
import * as useSafeAddress from '@/hooks/useSafeAddress'
import * as web3 from '@/hooks/wallets/web3'
import type { NewestAccount } from '@/services/ethswarm/client'
import { SwarmProvider } from '@/services/ethswarm/provider'
import { SwarmReader } from '@/services/ethswarm/reader'
import useNewestAccount from '../useNewestAccount'

const base = {
  ...{ block: 200, blockHash: '0x', timestamp: 1, firstBlock: 100, lastBlock: 300, lastTimestamp: 1 },
  snapshotReason: 'something newer is missing',
}

describe('useNewestAccount', () => {
  afterEach(() => {
    jest.useRealTimers()
  })

  it('asks again, less and less often, until the account is near the head, and shows the last answer meanwhile', async () => {
    jest.useFakeTimers()
    jest.spyOn(useSafeAddress, 'default').mockReturnValue('0x0000000000000000000000000000000000005AFE')
    const old = { block: 250, behind: 7200, isFinal: true }
    const near = { block: 310 }
    const newestAccount = jest
      .fn()
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(old)
      .mockRejectedValue(new Error('timeout'))
    const provider = new SwarmProvider(new SwarmReader({ base, rpc: jest.fn(), ens: jest.fn(), newestAccount }))
    jest.spyOn(web3, 'useWeb3ReadOnly').mockReturnValue(provider)
    const pass = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms))
    /** The next one after `ms`, and not before */
    const expectNext = async (ms: number) => {
      newestAccount.mockClear()
      await pass(ms - 1000)
      expect(newestAccount).not.toHaveBeenCalled()
      await pass(1000)
      expect(newestAccount).toHaveBeenCalledTimes(1)
    }

    const { result } = renderHook(() => useNewestAccount())
    expect(result.current).toBeUndefined()
    await pass(0)
    expect(result.current).toEqual({ base, newest: undefined })
    await expectNext(60_000)
    expect(result.current?.newest).toEqual(old)
    // A newer one was found, so soon again
    for (const minutes of [1, 2, 4, 5, 5]) await expectNext(minutes * 60_000)
    expect(result.current?.newest).toEqual(old)

    // Not in the background
    const hidden = jest.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    const show = async (isHidden: boolean) => {
      hidden.mockReturnValue(isHidden)
      act(() => void document.dispatchEvent(new Event('visibilitychange')))
      await pass(0)
    }
    newestAccount.mockClear()
    await pass(3_600_000)
    expect(newestAccount).not.toHaveBeenCalled()
    // Shown again it fails once more, as the network is not back yet, and is asked soon
    await show(false)
    expect(newestAccount).toHaveBeenCalledTimes(1)
    newestAccount.mockResolvedValue(near)
    await expectNext(60_000)
    expect(result.current?.newest).toEqual(near)
    newestAccount.mockClear()
    await pass(3_600_000)
    expect(newestAccount).not.toHaveBeenCalled()
    hidden.mockRestore()
  })

  it('asks once for all who show it, and goes on where it was when one comes back', async () => {
    jest.useFakeTimers()
    jest.spyOn(useSafeAddress, 'default').mockReturnValue('0x0000000000000000000000000000000000005AFE')
    const blocks = [250, 240, 250, 260]
    const newestAccount = jest.fn(
      async () => ({ block: blocks.shift(), behind: 7200, isFinal: false } as NewestAccount),
    )
    const provider = new SwarmProvider(new SwarmReader({ base, rpc: jest.fn(), ens: jest.fn(), newestAccount }))
    jest.spyOn(web3, 'useWeb3ReadOnly').mockReturnValue(provider)
    const pass = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms))

    const banner = renderHook(() => useNewestAccount())
    await pass(30_000)
    const balance = renderHook(() => useNewestAccount())
    expect(balance.result.current?.newest?.block).toBe(250)
    await pass(30_000)
    expect(newestAccount).toHaveBeenCalledTimes(2)
    expect(banner.result.current).toEqual(balance.result.current)

    // Nobody shows it: not asked. An older block, or the same again, is no news
    banner.unmount()
    balance.unmount()
    await pass(100_000)
    expect(newestAccount).toHaveBeenCalledTimes(2)
    const again = renderHook(() => useNewestAccount())
    await pass(19_000)
    expect(newestAccount).toHaveBeenCalledTimes(2)
    await pass(1_000)
    expect(newestAccount).toHaveBeenCalledTimes(3)
    await pass(239_000)
    expect(newestAccount).toHaveBeenCalledTimes(3)
    await pass(1_000)
    expect(again.result.current?.newest?.block).toBe(260)
    again.unmount()
  })
})
