import { act, renderHook } from '@/tests/test-utils'
import * as web3 from '@/hooks/wallets/web3'
import * as useSafeInfo from '@/hooks/useSafeInfo'
import * as decode from '@/services/tx/decodeCall'
import * as historyTx from '@/services/ethswarm/historyTx'
import * as historyStore from '@/services/ethswarm/historyStore'
import type { HistoryItem, HistoryLoader, HistoryState } from '@/services/ethswarm/historyLoader'
import { SwarmProvider } from '@/services/ethswarm/provider'
import { SwarmReadError } from '@/services/ethswarm/reader'
import { CALLS } from '@/services/ethswarm/tokenCalls'
import { POLLING_INTERVAL } from '@/config/constants'
import { defaultAbiCoder, hexZeroPad } from 'ethers/lib/utils'
import { getSwarmStatus, setSwarmStatus } from '@/services/ethswarm/status'
import { useLoadTxHistory } from '@/hooks/loadables/useLoadTxHistory'
import { useSwarmHistoryState, useSwarmTransactions } from '@/hooks/useSwarmHistory'

const sources = { from: 'build', reason: 'this node does not have the catalog' } as const

const A = '0x000000000000000000000000000000000000000a'
const B = '0x000000000000000000000000000000000000000b'
const C = '0x000000000000000000000000000000000000000c'

const execution: HistoryItem = {
  ...{ id: 'a', txHash: '0x01', block: 1500, timestamp: 1000, sender: B, transfers: [] },
  ...{ kind: 'execution', safeTxHash: '0x02', isSuccess: true, input: '0x', isDirect: true },
}

const createLoader = (start: Partial<HistoryState>) => {
  let state: HistoryState = {
    items: [],
    isLoading: false,
    hasMore: true,
    missing: [],
    gaps: [],
    newerCount: 0,
    unreadableCount: 0,
    ...start,
  }
  const listeners = new Set<() => void>()
  return {
    loadFirst: jest.fn(),
    stopHead: jest.fn(),
    loadMore: jest.fn(),
    knowsUsedNonces: jest.fn(() => false),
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
    // What the user added is kept there
    window.localStorage.clear()
    const provider = Object.create(SwarmProvider.prototype)
    jest.spyOn(web3, 'useMultiWeb3ReadOnly').mockReturnValue(provider)
    jest
      .spyOn(historyStore, 'getHistoryLoader')
      .mockImplementation((_, address) => loaders[address] as unknown as HistoryLoader)
    setSwarmStatus({ state: 'ready', base: {} as any, node: '', sources, failures: {} })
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

  it('asks again by itself while a failure leaves the used nonces unknown', () => {
    jest.useFakeTimers()
    const loader = (loaders[C] = createLoader({ error: new Error('no answer') }))
    open(C)
    renderHook(() => useLoadTxHistory())
    act(() => jest.advanceTimersByTime(POLLING_INTERVAL))
    expect(loader.loadMore).toHaveBeenCalledTimes(1)

    loader.knowsUsedNonces.mockReturnValue(true)
    act(() => loader.set({ error: new Error('no answer to a later read') }))
    act(() => jest.advanceTimersByTime(2 * POLLING_INTERVAL))
    expect(loader.loadMore).toHaveBeenCalledTimes(1)
    jest.useRealTimers()
  })

  it('goes on by itself after what was only received, but not after what does not verify', () => {
    jest.useFakeTimers()
    const loader = (loaders[C] = createLoader({ fromBlock: 1500 }))
    open(C)
    const { unmount } = renderHook(() => useLoadTxHistory())
    act(() => jest.advanceTimersByTime(POLLING_INTERVAL))
    expect(loader.loadMore).toHaveBeenCalledTimes(1)
    unmount()

    const error = Object.assign(new Error('another root'), { name: 'VerifyError' })
    const other = (loaders[C] = createLoader({ error }))
    renderHook(() => useLoadTxHistory())
    act(() => jest.advanceTimersByTime(2 * POLLING_INTERVAL))
    expect(other.loadMore).not.toHaveBeenCalled()
    jest.useRealTimers()
  })

  it('reports the same failure only once, until it is over', () => {
    const loader = (loaders[C] = createLoader({ error: new Error('no answer') }))
    open(C)
    const { result } = renderHook(() => useLoadTxHistory())
    const [, first] = result.current
    act(() => loader.set({ isLoading: true, error: undefined }))
    act(() => loader.set({ isLoading: false, error: new Error('no answer (Dec 6, 2026)') }))
    expect(first).toBeDefined()
    expect(result.current[1]).toBe(first)

    act(() => loader.set({ isLoading: false, error: undefined }))
    expect(result.current[1]).toBeUndefined()
  })

  it('does not take the failure of one Safe for that of the next', () => {
    loaders[C] = createLoader({ error: new Error('no answer') })
    open(C)
    const { result, rerender } = renderHook(() => useLoadTxHistory())
    const [, first] = result.current
    loaders[B] = createLoader({ isLoading: true })
    open(B)
    rerender()
    expect(result.current[1]).toBeUndefined()
    act(() => loaders[B].set({ isLoading: false, error: new Error('no answer') }))
    expect(result.current[1]).toBeDefined()
    expect(result.current[1]).not.toBe(first)
  })

  it('reads the decimals of a collection that is a token as well', async () => {
    const collection = '0x000000000000000000000000000000000000000e'
    const initialReduxState = { customCollectibles: { '1': [{ address: collection, name: 'Mix', symbol: 'MIX' }] } }
    const tryCall = jest.fn(async (_: string, data: string) =>
      data === CALLS.decimals ? hexZeroPad('0x02', 32) : defaultAbiCoder.encode(['string'], ['XYZ']),
    )
    jest
      .spyOn(web3, 'useMultiWeb3ReadOnly')
      .mockReturnValue(Object.assign(Object.create(SwarmProvider.prototype), { tryCall }))
    open(A)
    const nft = { type: 'erc721', token: C, from: B, to: A, tokenId: '1' }
    const transfers = [nft, ...[collection, C].map((token) => ({ type: 'erc20', token, from: B, to: A, value: '100' }))]
    const state = { items: [{ ...execution, transfers }] } as unknown as HistoryState
    const { result } = renderHook(() => useSwarmTransactions(state), { initialReduxState })
    const info = (i = 1) => (result.current[0].details.transfers?.[i] as any).transferInfo
    expect(info()).toMatchObject({ tokenSymbol: 'of an unknown token', trusted: false })
    await act(async () => {})
    expect(info()).toMatchObject({ tokenSymbol: 'MIX', decimals: 2, trusted: true })
    // One that nobody added, and of which the NFT was read first
    expect(info(2)).toMatchObject({ tokenSymbol: 'XYZ', decimals: 2, trusted: false })
  })

  it('takes a collection that the user added as trusted', () => {
    const collection = '0x000000000000000000000000000000000000000d'
    const initialReduxState = { customCollectibles: { '1': [{ address: collection, name: 'Cats', symbol: 'CAT' }] } }
    open(A)
    const nft = (token: string) => ({ type: 'erc721', token, from: B, to: A, tokenId: '1' } as const)
    const state = { items: [{ ...execution, transfers: [nft(collection), nft(B)] }] } as unknown as HistoryState
    jest.spyOn(web3, 'useMultiWeb3ReadOnly').mockReturnValue(undefined)
    const { result } = renderHook(() => useSwarmTransactions(state), { initialReduxState })
    const infos = result.current[0].details.transfers?.map(({ transferInfo }: any) => transferInfo)
    expect(infos).toMatchObject([{ tokenSymbol: 'CAT', trusted: true }, { trusted: false }])
  })

  it('shows the list although the call of one item cannot be shown', async () => {
    jest.spyOn(web3, 'useMultiWeb3ReadOnly').mockReturnValue(undefined)
    open(A)
    const show = historyTx.toDetailedTransaction
    jest.spyOn(historyTx, 'toDetailedTransaction').mockImplementation((safe, item, getToken, decoded) => {
      if (decoded) throw new TypeError('undefined')
      return show(safe, item, getToken, decoded)
    })
    jest.spyOn(decode, 'decodeCall').mockResolvedValue({ method: 'odd', parameters: [] })
    const safeTx = { to: C, value: '0', data: '0x12345678', operation: 0, nonce: 1, safeTxGas: '0', baseGas: '0' }
    const called = { ...execution, call: { safeTx: { ...safeTx, gasPrice: '0', gasToken: C, refundReceiver: C } } }
    const state = { items: [called, { ...execution, id: 'b' }] } as unknown as HistoryState
    const { result } = renderHook(() => useSwarmTransactions(state))
    await act(async () => {})
    expect(historyTx.toDetailedTransaction).toHaveBeenCalledWith(A, called, expect.anything(), expect.anything())
    expect(result.current).toHaveLength(2)
    jest.restoreAllMocks()
  })

  it('asks a token again that the node did not answer for, and not one whose contract fails', async () => {
    jest.useFakeTimers()
    const token = (address: string) => ({ type: 'erc20', token: address, from: B, to: A, value: '100' } as const)
    const text = (value: string) => defaultAbiCoder.encode(['string'], [value])
    let isNodeDown = true
    const tryCall = jest.fn(async (address: string, data: string) => {
      if (address === B) throw new SwarmReadError('invalid opcode', -32000)
      if (isNodeDown) throw new Error('no answer')
      return data === CALLS.decimals ? hexZeroPad('0x02', 32) : text('ABC')
    })
    jest
      .spyOn(web3, 'useMultiWeb3ReadOnly')
      .mockReturnValue(Object.assign(Object.create(SwarmProvider.prototype), { tryCall }))
    open(A)
    const state = { items: [{ ...execution, transfers: [token(C), token(B)] }] } as unknown as HistoryState
    const { result } = renderHook(() => useSwarmTransactions(state))
    const symbols = () => result.current[0].details.transfers?.map(({ transferInfo }: any) => transferInfo.tokenSymbol)
    await act(() => jest.advanceTimersByTimeAsync(100))
    expect(symbols()).toEqual(['of an unknown token', 'of an unknown token'])
    const count = tryCall.mock.calls.filter(([address]) => address === B).length

    isNodeDown = false
    await act(() => jest.advanceTimersByTimeAsync(31_000))
    expect(symbols()).toEqual(['ABC', 'of an unknown token'])
    expect(tryCall.mock.calls.filter(([address]) => address === B)).toHaveLength(count)
    jest.useRealTimers()
  })

  it('follows its loader', () => {
    open(A)
    const { result } = renderHook(() => useSwarmHistoryState())
    expect(result.current).toMatchObject({ safeAddress: A, state: { fromBlock: 1500 } })
    act(() => loaders[A].set({ fromBlock: 1200 }))
    expect(result.current.state?.fromBlock).toBe(1200)
  })
})
