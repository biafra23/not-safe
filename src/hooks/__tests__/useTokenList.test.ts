import { act, renderHook, waitFor } from '@/tests/test-utils'
import { SAFE_TOKEN_ADDRESSES } from '@/config/constants'
import { useCurrentChain } from '@/hooks/useChains'
import { BUNDLED_TOKEN_LIST, useTokenList } from '@/hooks/useTokenList'
import * as exceptions from '@/services/exceptions'
import { hexZeroPad } from 'ethers/lib/utils'

jest.mock('@/hooks/useChains', () => ({
  useCurrentChain: jest.fn(),
}))

describe('useTokenList', () => {
  const mockUseCurrentChain = useCurrentChain as jest.MockedFunction<typeof useCurrentChain>
  let mockLogError: jest.SpyInstance

  beforeEach(() => {
    jest.clearAllMocks()

    mockUseCurrentChain.mockReturnValue({
      chainId: '1',
    } as any)

    Object.defineProperty(global, 'fetch', {
      writable: true,
      value: jest.fn().mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve({
            tokens: [
              {
                chainId: 101,
                address: '5mbK36SZ7J19An8jFochhQS4of8g6BwUjbeCSxBSoWdp',
                name: 'Wrapped SOL',
                symbol: 'wSOL',
                decimals: 9,
                logoURI: '',
              },
              {
                chainId: 1,
                address: 'invalid-address',
                name: 'Broken token',
                symbol: 'BROKEN',
                decimals: 18,
                logoURI: '',
              },
              {
                chainId: 1,
                address: hexZeroPad('0x111', 20),
                name: 'Valid token',
                symbol: 'VALID',
                decimals: 18,
                logoURI: '',
              },
            ],
          }),
      }),
    })

    mockLogError = jest
      .spyOn(exceptions, 'logError')
      .mockImplementation((content, thrown) => new exceptions.CodedException(content, thrown))
  })

  test('ignores non-EVM addresses and keeps valid list tokens', async () => {
    const { result } = renderHook(() => useTokenList('https://example.com/token-list.json', true))

    await waitFor(() => {
      expect(result.current).toBeDefined()
      expect(result.current?.map((token) => token.address)).toEqual([
        '0x0000000000000000000000000000000000000111',
        SAFE_TOKEN_ADDRESSES['1'],
      ])
      expect(mockLogError).not.toHaveBeenCalled()
    })
  })

  test('loads the bundled Uniswap list for the current chain, without a request', async () => {
    const { result } = renderHook(() => useTokenList(BUNDLED_TOKEN_LIST, true))

    await waitFor(() => expect(result.current).toBeDefined())

    expect(result.current?.find((token) => token.symbol === 'USDC')?.address).toBe(
      '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
    )
    expect(result.current?.every((token) => token.chainId === 1)).toBe(true)
    expect(global.fetch).not.toHaveBeenCalled()
    expect(mockLogError).not.toHaveBeenCalled()
  })

  test('logs an error and returns no list when the request is refused', async () => {
    ;(global.fetch as jest.Mock).mockResolvedValue({ ok: false, text: () => Promise.resolve('Too many requests') })

    const { result } = renderHook(() => useTokenList('https://example.com/token-list.json', true))

    await waitFor(() => expect(mockLogError).toHaveBeenCalledWith(exceptions.Errors._601, 'Too many requests'))
    expect(result.current).toBeUndefined()
  })

  test('ignores a list that arrives after another one was selected', async () => {
    let answer: (response: unknown) => void = () => {}
    ;(global.fetch as jest.Mock).mockReturnValue(new Promise((resolve) => (answer = resolve)))

    const { result, rerender } = renderHook(({ uri }) => useTokenList(uri, true), {
      initialProps: { uri: 'https://example.com/slow.json' },
    })
    rerender({ uri: BUNDLED_TOKEN_LIST })
    await waitFor(() => expect(result.current).toBeDefined())
    const bundled = result.current

    await act(async () => answer({ ok: true, json: () => Promise.resolve({ tokens: [] }) }))

    expect(result.current).toBe(bundled)
  })
})
