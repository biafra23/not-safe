import { renderHook, waitFor } from '@/tests/test-utils'
import * as web3 from '@/hooks/wallets/web3'
import { SwarmProvider } from '@/services/ethswarm/provider'
import { SwarmReader } from '@/services/ethswarm/reader'
import { formatDay } from '@/services/ethswarm/format'
import useSwarmName from '../useSwarmName'

const base = { block: 200, blockHash: '0x', timestamp: 1_000_000, firstBlock: 1, lastBlock: 300, lastTimestamp: 2 }
const ADDRESS = '0x0000000000000000000000000000000000000001'

describe('useSwarmName', () => {
  const ens = jest.fn(async () => 'safe.eth')

  beforeEach(() => {
    ens.mockClear()
    const reader = new SwarmReader({ base, rpc: jest.fn(), newestAccount: jest.fn(), ens })
    jest.spyOn(web3, 'useWeb3ReadOnly').mockReturnValue(new SwarmProvider(reader))
  })

  it('gives the name and the day it is from', async () => {
    const { result } = renderHook(() => useSwarmName(ADDRESS))

    // The first test also waits for modules to load, which takes longer than the usual second on a busy machine
    const expected = { name: 'safe.eth', note: `ENS, ${formatDay(base.timestamp)}` }
    await waitFor(() => expect(result.current).toEqual(expected), { timeout: 10_000 })
  }, 15_000)

  it('gives the day of the snapshot where the state is newer', async () => {
    const snapshot = { block: 100, timestamp: 500_000 }
    const reader = new SwarmReader({ base: { ...base, snapshot }, rpc: jest.fn(), newestAccount: jest.fn(), ens })
    jest.spyOn(web3, 'useWeb3ReadOnly').mockReturnValue(new SwarmProvider(reader))
    const { result } = renderHook(() => useSwarmName(ADDRESS))

    await waitFor(() => expect(result.current?.note).toBe(`ENS, ${formatDay(snapshot.timestamp)}`))
  })

  it('renders once where there is nothing to look up', () => {
    const render = jest.fn(() => useSwarmName(undefined))
    renderHook(render)

    expect(render).toHaveBeenCalledTimes(1)
  })

  it.each([undefined, '', '0x1234'])('looks nothing up for %j', (address) => {
    const { result } = renderHook(() => useSwarmName(address))

    expect(result.current).toBeUndefined()
    expect(ens).not.toHaveBeenCalled()
  })
})
