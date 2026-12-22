import * as store from '@/store'
import { FEATURES } from '@/utils/chains'
import { TOKEN_LISTS } from '@/store/settingsSlice'
import { renderHook } from '@/tests/test-utils'
import { useCurrentChain } from '@/hooks/useChains'
import { BUNDLED_TOKEN_LIST, useTokenList } from '@/hooks/useTokenList'
import { useCustomTokens } from '@/hooks/useCustomTokens'
import { useTokens } from '../useTokens'

jest.mock('@/hooks/useChains', () => ({
  useCurrentChain: jest.fn(),
}))

jest.mock('@/hooks/useTokenList', () => ({
  ...jest.requireActual('@/hooks/useTokenList'),
  useTokenList: jest.fn(),
}))

jest.mock('@/hooks/useCustomTokens', () => ({
  useCustomTokens: jest.fn(),
}))

describe('useTokens', () => {
  const mockUseCurrentChain = useCurrentChain as jest.MockedFunction<typeof useCurrentChain>
  const mockUseTokenList = useTokenList as jest.MockedFunction<typeof useTokenList>
  const mockUseCustomTokens = useCustomTokens as jest.MockedFunction<typeof useCustomTokens>

  beforeEach(() => {
    jest.clearAllMocks()

    mockUseCurrentChain.mockReturnValue({
      chainId: '1',
      features: [FEATURES.DEFAULT_TOKENLIST],
    } as any)
    mockUseTokenList.mockReturnValue([])
    mockUseCustomTokens.mockReturnValue([])
  })

  test('uses the bundled list for the Uniswap token list', () => {
    jest.spyOn(store, 'useAppSelector').mockImplementation((selector) =>
      selector({
        settings: {
          tokenList: TOKEN_LISTS.ALL,
          env: { ipfs: '' },
        },
      } as store.RootState),
    )

    renderHook(() => useTokens())

    expect(mockUseTokenList).toHaveBeenCalledWith(BUNDLED_TOKEN_LIST, true)
  })

  test('uses the bundled list for the Uniswap token list with a custom IPFS gateway too', () => {
    jest.spyOn(store, 'useAppSelector').mockImplementation((selector) =>
      selector({
        settings: {
          tokenList: TOKEN_LISTS.ALL,
          env: { ipfs: 'https://my.gateway.example' },
        },
      } as store.RootState),
    )

    renderHook(() => useTokens())

    expect(mockUseTokenList).toHaveBeenCalledWith(BUNDLED_TOKEN_LIST, true)
  })

  test('uses a real custom token list from ipfs://', () => {
    const customTokenList = 'ipfs://bafybeibfuyyvx5es7eribsgd2u5m2775nhdt53dwnj6sep7ucqjo46rb6q'

    jest.spyOn(store, 'useAppSelector').mockImplementation((selector) =>
      selector({
        settings: {
          tokenList: customTokenList,
          env: { ipfs: '' },
        },
      } as store.RootState),
    )

    renderHook(() => useTokens())

    expect(mockUseTokenList).toHaveBeenCalledWith(
      'https://dweb.link/ipfs/bafybeibfuyyvx5es7eribsgd2u5m2775nhdt53dwnj6sep7ucqjo46rb6q',
      true,
    )
  })

  test('does not load invalid custom token list URLs', () => {
    jest.spyOn(store, 'useAppSelector').mockImplementation((selector) =>
      selector({
        settings: {
          tokenList: 'not-a-url',
          env: { ipfs: '' },
        },
      } as store.RootState),
    )

    renderHook(() => useTokens())

    expect(mockUseTokenList).toHaveBeenCalledWith(undefined, false)
  })

  test('uses a custom IPFS gateway for a custom token list from ipfs://', () => {
    jest.spyOn(store, 'useAppSelector').mockImplementation((selector) =>
      selector({
        settings: {
          tokenList: 'ipfs://bafybeibfuyyvx5es7eribsgd2u5m2775nhdt53dwnj6sep7ucqjo46rb6q',
          env: { ipfs: 'https://my.gateway.example' },
        },
      } as store.RootState),
    )

    renderHook(() => useTokens())

    expect(mockUseTokenList).toHaveBeenCalledWith(
      'https://my.gateway.example/ipfs/bafybeibfuyyvx5es7eribsgd2u5m2775nhdt53dwnj6sep7ucqjo46rb6q',
      true,
    )
  })

  test('uses no list when the settings lack one', () => {
    jest
      .spyOn(store, 'useAppSelector')
      .mockImplementation((selector) =>
        selector({ settings: { tokenList: null, env: { ipfs: '' } } } as unknown as store.RootState),
      )

    renderHook(() => useTokens())

    expect(mockUseTokenList).toHaveBeenCalledWith(undefined, false)
  })
})
