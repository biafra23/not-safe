import { act, renderHook } from '@/tests/test-utils'
import * as useSafeAddress from '@/hooks/useSafeAddress'
import * as web3 from '@/hooks/wallets/web3'
import { SwarmProvider } from '@/services/ethswarm/provider'
import { SwarmReader } from '@/services/ethswarm/reader'
import useNewestAccount from '../useNewestAccount'

const base = { block: 200, blockHash: '0x', timestamp: 1, firstBlock: 100, lastBlock: 300, lastTimestamp: 1 }

describe('useNewestAccount', () => {
  afterEach(() => {
    jest.useRealTimers()
  })

  it('asks again, less and less often, until the account is near the head, and shows the last answer meanwhile', async () => {
    jest.useFakeTimers()
    jest.spyOn(useSafeAddress, 'default').mockReturnValue('0x0000000000000000000000000000000000005AFE')
    const old = { block: 250, behind: 7200 }
    const near = { block: 310 }
    const newestAccount = jest
      .fn()
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(old)
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce({ block: 240, behind: 7400 })
      .mockResolvedValue(near)
    const provider = new SwarmProvider(new SwarmReader({ base, rpc: jest.fn(), ens: jest.fn(), newestAccount }))
    jest.spyOn(web3, 'useWeb3ReadOnly').mockReturnValue(provider)
    const pass = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms))

    const { result } = renderHook(() => useNewestAccount())
    expect(result.current).toBeUndefined()
    await pass(0)
    expect(result.current).toEqual({ base, newest: undefined })
    await pass(59_000)
    expect(newestAccount).toHaveBeenCalledTimes(1)
    await pass(1_000)
    expect(result.current?.newest).toEqual(old)
    // Neither a failed read nor an older account takes the place of a proven one
    await pass(119_000)
    expect(newestAccount).toHaveBeenCalledTimes(2)
    await pass(1_000)
    expect(newestAccount).toHaveBeenCalledTimes(3)
    expect(result.current?.newest).toEqual({ block: 250, behind: 7200 + 120 })
    await pass(240_000)
    expect(newestAccount).toHaveBeenCalledTimes(4)
    expect(result.current?.newest).toEqual({ block: 250, behind: 7200 + 360 })
    // Not in the background
    const hidden = jest.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    await pass(3_600_000)
    expect(newestAccount).toHaveBeenCalledTimes(4)
    hidden.mockReturnValue(false)
    act(() => void document.dispatchEvent(new Event('visibilitychange')))
    await pass(0)
    expect(result.current?.newest).toEqual(near)
    await pass(3_600_000)
    expect(newestAccount).toHaveBeenCalledTimes(5)
    hidden.mockRestore()
  })
})
