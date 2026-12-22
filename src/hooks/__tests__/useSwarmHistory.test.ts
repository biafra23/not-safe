import { act, renderHook } from '@/tests/test-utils'
import * as web3 from '@/hooks/wallets/web3'
import * as useSafeInfo from '@/hooks/useSafeInfo'
import * as historyStore from '@/services/ethswarm/historyStore'
import type { HistoryItem, HistoryLoader, HistoryState } from '@/services/ethswarm/historyLoader'
import { SwarmProvider } from '@/services/ethswarm/provider'
import { getSwarmStatus, setSwarmStatus } from '@/services/ethswarm/status'
import { useLoadTxHistory } from '@/hooks/loadables/useLoadTxHistory'
import { useSwarmHistoryState } from '@/hooks/useSwarmHistory'

const A = '0x000000000000000000000000000000000000000a'
const B = '0x000000000000000000000000000000000000000b'

const execution: HistoryItem = {
  ...{ id: 'a', txHash: '0x01', block: 1500, timestamp: 1000, sender: B, transfers: [] },
  ...{ kind: 'execution', safeTxHash: '0x02', isSuccess: true, input: '0x', isDirect: true },
}

const createLoader = (start: Partial<HistoryState>) => {
  let state: HistoryState = { items: [], isLoading: false, hasMore: true, missing: [], newerCount: 0, ...start }
  const listeners = new Set<() => void>()
  return {
    loadFirst: jest.fn(),
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    set: (change: Partial<HistoryState>) => {
      state = { ...state, ...change }
      listeners.forEach((listener) => listener())
    },
  }
}

const open = (safeAddress: string) =>
  jest.spyOn(useSafeInfo, 'default').mockReturnValue({
    ...{ safeAddress, safeLoaded: true, safeLoading: false },
    safe: { chainId: '1', version: '1.4.1', address: { value: safeAddress } } as any,
  })

describe('the history of the open Safe', () => {
  const loaders: Record<string, ReturnType<typeof createLoader>> = {
    [A]: createLoader({ items: [execution], fromBlock: 1500, fromTime: 1000 }),
    [B]: createLoader({}),
  }
  const range = () => {
    const status = getSwarmStatus()
    return status?.state === 'ready' ? status.history : undefined
  }

  beforeEach(() => {
    const provider = Object.create(SwarmProvider.prototype)
    jest.spyOn(web3, 'useMultiWeb3ReadOnly').mockReturnValue(provider)
    jest
      .spyOn(historyStore, 'getHistoryLoader')
      .mockImplementation((_, address) => loaders[address] as unknown as HistoryLoader)
    setSwarmStatus({ state: 'ready', base: {} as any, node: '', failures: {} })
  })

  it('belongs to the Safe it was read for while another one opens', () => {
    open(A)
    // The URL names the other Safe at once
    const router = { query: { safe: `eth:${B}` } }
    const { result, rerender } = renderHook(() => useLoadTxHistory(), { routerProps: router })
    expect(range()).toEqual({ safeAddress: A, block: 1500, timestamp: 1000 })
    expect(Object.keys(result.current[0] ?? {})).toEqual([`multisig_${A}_0x02`])

    open(B)
    rerender()
    expect(loaders[B].loadFirst).toHaveBeenCalled()
    expect(range()?.safeAddress).toBe(A)
    expect(result.current[0]).toBeUndefined()

    act(() => loaders[B].set({ fromBlock: 1000, hasMore: false }))
    expect(range()).toEqual({ safeAddress: B, block: 1000, timestamp: undefined })
    expect(result.current[0]).toEqual({})
  })

  it('follows its loader', () => {
    open(A)
    const { result } = renderHook(() => useSwarmHistoryState())
    expect(result.current).toMatchObject({ safeAddress: A, state: { fromBlock: 1500 } })
    act(() => loaders[A].set({ fromBlock: 1200 }))
    expect(result.current.state?.fromBlock).toBe(1200)
  })
})
