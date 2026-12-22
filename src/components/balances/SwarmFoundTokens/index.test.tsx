import { fireEvent, render } from '@/tests/test-utils'
import * as finderHooks from '@/hooks/useTokenFinder'
import * as web3 from '@/hooks/wallets/web3'
import * as status from '@/services/ethswarm/status'
import type { FoundToken, TokenFinder, TokenFinderState } from '@/services/ethswarm/tokenFinder'
import SwarmFoundTokens from '.'

const base = { block: 200, blockHash: '0x', timestamp: 1, firstBlock: 100, lastBlock: 300, lastTimestamp: 1 }

const token = (symbol: string, trust: FoundToken['trust'], digit: number): FoundToken => ({
  address: `0x${digit.toString().repeat(40)}`,
  symbol,
  name: `${symbol} name`,
  decimals: 0,
  balance: BigInt(5),
  change: BigInt(0),
  trust,
})

const show = (state: Partial<TokenFinderState>, freedom?: { connected: boolean }) => {
  const start = jest.fn()
  const findMore = jest.fn()
  jest.spyOn(finderHooks, 'useTokenFinder').mockReturnValue({ start, findMore } as unknown as TokenFinder)
  jest.spyOn(finderHooks, 'useFoundTokens').mockReturnValue({
    tokens: [],
    nfts: [],
    cutCollections: [],
    isLoading: false,
    checked: 0,
    total: 0,
    isIndexRead: false,
    missing: 0,
    isChangeWhole: false,
    ...state,
  })
  jest.spyOn(web3, 'useWeb3ReadOnly').mockReturnValue(undefined)
  jest.spyOn(status, 'useSwarmStatus').mockReturnValue({ state: 'ready', base, node: '', failures: {} })
  jest
    .spyOn(status, 'useFreedomSource')
    .mockReturnValue(freedom && { ...freedom, isWaiting: false, connect: async () => {} })
  return { ...render(<SwarmFoundTokens />), start, findMore }
}

describe('SwarmFoundTokens', () => {
  it('starts the search, and says how far it got', () => {
    const { start, findMore, getByTestId, getByRole } = show({ checked: 100, total: 2745, isIndexRead: true })

    expect(start).toHaveBeenCalled()
    expect(getByTestId('swarm-found-tokens')).toHaveTextContent('in 100 of 2,745 transactions')
    fireEvent.click(getByRole('button', { name: 'Look at 100 more' }))
    expect(findMore).toHaveBeenCalled()
  })

  it('gives no count before the first transactions are listed', () => {
    const { getByTestId } = show({ isLoading: true })

    expect(getByTestId('swarm-found-tokens')).toHaveTextContent('Looking for tokens in the transactions')
    expect(getByTestId('swarm-found-tokens')).not.toHaveTextContent('Looked for')
  })

  it('offers nothing more once all is looked at', () => {
    const { queryByRole } = show({ checked: 3, total: 3, isIndexRead: true, isChangeWhole: true })
    expect(queryByRole('button')).toBeNull()
  })

  it('leaves the start to the user in a Freedom Browser that is not connected', () => {
    const { start, findMore, getByRole } = show({}, { connected: false })

    expect(start).not.toHaveBeenCalled()
    fireEvent.click(getByRole('button', { name: 'Look for tokens' }))
    expect(findMore).toHaveBeenCalled()
  })

  it('hides what may be spam until it is asked for, and warns of a lookalike', () => {
    const tokens = [token('GOOD', 'used', 1), token('SPAM', 'unknown', 2), token('USDC', 'lookalike', 3)]
    const { getByTestId, getByRole, queryByText } = show({ tokens, checked: 3, total: 3, isIndexRead: true })

    expect(getByTestId('swarm-hidden-tokens')).toHaveTextContent('2 tokens hidden')
    expect(queryByText('SPAM name')).toBeNull()

    fireEvent.click(getByRole('button', { name: 'Show' }))
    expect(queryByText('SPAM name')).toBeInTheDocument()
    expect(queryByText('GOOD name')).toBeNull()
    expect(getByTestId('swarm-hidden-tokens')).toHaveTextContent('Not the well-known USDC')
  })
})
