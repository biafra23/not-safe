import type { SwarmBase } from '@/services/ethswarm/client'
import { fireEvent, render, waitFor } from '@/tests/test-utils'
import * as finderHooks from '@/hooks/useTokenFinder'
import * as useBalances from '@/hooks/useBalances'
import * as web3 from '@/hooks/wallets/web3'
import { SwarmProvider } from '@/services/ethswarm/provider'
import * as status from '@/services/ethswarm/status'
import type { FoundToken, TokenFinder, TokenFinderState } from '@/services/ethswarm/tokenFinder'
import SwarmFoundTokens from '.'

const sources = { from: 'build', reason: 'this node does not have the catalog' } as const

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

const show = (
  state: Partial<TokenFinderState>,
  freedom?: { connected: boolean },
  provider?: SwarmProvider,
  at: SwarmBase = base,
) => {
  const start = jest.fn()
  const findMore = jest.fn()
  const askAll = jest.fn()
  jest
    .spyOn(finderHooks, 'useTokenFinder')
    .mockReturnValue({ start, findMore, askAll, setAdded: jest.fn() } as unknown as TokenFinder)
  jest.spyOn(finderHooks, 'useTokenFinderState').mockReturnValue({
    tokens: [],
    nfts: [],
    cutCollections: [],
    isLoading: false,
    checked: 0,
    total: 0,
    isIndexRead: false,
    missing: 0,
    failed: 0,
    isChangeWhole: false,
    unasked: 0,
    isSinceCut: false,
    named: [],
    unread: [],
    unlisted: [],
    ...state,
  })
  jest.spyOn(web3, 'useWeb3ReadOnly').mockReturnValue(provider)
  jest.spyOn(status, 'useSwarmStatus').mockReturnValue({ state: 'ready', base: at, node: '', sources, failures: {} })
  jest
    .spyOn(status, 'useFreedomSource')
    .mockReturnValue(freedom && { ...freedom, isWaiting: false, connect: async () => true })
  return { ...render(<SwarmFoundTokens />), start, findMore, askAll }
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

  it('says so when there is nothing to look at', () => {
    const { getByTestId } = show({ isIndexRead: true, isChangeWhole: true })
    expect(getByTestId('swarm-found-tokens')).toHaveTextContent('No transaction has an event that names this Safe')
    expect(getByTestId('swarm-found-tokens')).not.toHaveTextContent('0 of 0')
  })

  it('says from when on it looked, by an estimate where that block is not on the node', async () => {
    const found = { isIndexRead: true, total: 3, checked: 3 }
    const blockTime = jest.fn(async (block: number) => {
      if (block === 20_000_000) throw new Error('not there')
      return 1797334980
    })
    const provider = Object.assign(Object.create(SwarmProvider.prototype), { blockTime })
    const text = (firstBlock: number) => show({ ...found, firstBlock }, undefined, provider).container

    const known = text(26_000_000)
    await waitFor(() => expect(known).toHaveTextContent('3 of 3 transactions since Dec 15, 2026 with'))
    const unknown = text(20_000_000)
    expect(unknown).toHaveTextContent('transactions since block 20,000,000 with')
    await waitFor(() =>
      expect(unknown).toHaveTextContent(/transactions since block 20,000,000 \(about Jun \d, 2024, .*\) with/),
    )
    blockTime.mockClear()
    expect(text(0)).toHaveTextContent('3 of 3 transactions with an event')
    expect(blockTime).not.toHaveBeenCalled()
  })

  it('offers to check the well-known tokens that the Safe may have got in a transaction the node lacks', () => {
    const { askAll, getByRole } = show({ isIndexRead: true, missing: 3, unasked: 50 })
    fireEvent.click(getByRole('button', { name: /Check all/ }))
    expect(askAll).toHaveBeenCalled()
  })

  it('never calls the list complete while well-known tokens were not asked for', () => {
    const all = { isIndexRead: true, checked: 3, total: 3, isChangeWhole: true, unasked: 50 }
    const old = { ...base, snapshot: { block: 1, timestamp: 1797334980 } }
    expect(show({ ...all, isSinceCut: true }, undefined, undefined, old).container).toHaveTextContent(
      'Not all transactions',
    )
    expect(show(all, undefined, undefined, old).container).toHaveTextContent('known only from an index')
  })

  it('says so when the node has none of the transactions', () => {
    const { getByTestId } = show({ isIndexRead: true, missing: 3 })
    expect(getByTestId('swarm-found-tokens')).toHaveTextContent('None of the 3 transactions with an event')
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

  it('does not call a token hidden that the token list shows', () => {
    const spam = token('SPAM', 'unknown', 2)
    const tokenInfo = { address: spam.address, symbol: 'SPAM', name: 'SPAM', decimals: 0, logoUri: '' }
    const mock = jest
      .spyOn(useBalances, 'default')
      .mockReturnValue({ balances: [{ tokenInfo }], loading: false } as unknown as ReturnType<
        typeof useBalances.default
      >)
    const { queryByTestId } = show({ tokens: [spam], checked: 1, total: 1, isIndexRead: true })

    expect(queryByTestId('swarm-hidden-tokens')).toBeNull()
    mock.mockRestore()
  })

  it('says what could not be read, and tries again', () => {
    const { findMore, getByTestId, getByRole } = show({ checked: 1, total: 1, isIndexRead: true, unread: ['0x1'] })

    expect(getByTestId('swarm-found-tokens')).toHaveTextContent('One contract could not be read')
    fireEvent.click(getByRole('button', { name: 'Try again' }))
    expect(findMore).toHaveBeenCalled()
  })

  it('offers to try transactions again that could not be read', () => {
    const { getByTestId, getByRole } = show({ checked: 2, total: 3, failed: 1, isIndexRead: true })

    expect(getByTestId('swarm-found-tokens')).toHaveTextContent('One transaction could not be read')
    expect(getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })

  it('hides what may be spam until it is asked for, and warns of a lookalike', () => {
    const tokens = [token('GOOD', 'used', 1), token('SPAM', 'unknown', 2), token('USDC', 'lookalike', 3)]
    const { getByTestId, getByRole, queryByText } = show({ tokens, checked: 3, total: 3, isIndexRead: true })

    expect(getByTestId('swarm-hidden-tokens')).toHaveTextContent('2 tokens hidden')
    expect(queryByText('SPAM name')).toBeNull()

    fireEvent.click(getByRole('button', { name: 'Show' }))
    expect(queryByText('SPAM name')).toBeInTheDocument()
    expect(queryByText('GOOD name')).toBeNull()
    expect(getByTestId('swarm-hidden-tokens')).toHaveTextContent('Not the well-known token')
  })

  it('names the contracts that gave no usable answer, which it does not ask again', () => {
    const { getByTestId, queryByRole } = show({
      ...{ checked: 1, total: 1, isIndexRead: true },
      unlisted: [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ address: `0x${`${n}`.repeat(40)}`, isNft: n === 8 })),
    })
    expect(getByTestId('swarm-found-tokens')).toHaveTextContent('Not listed, as they give no usable answer')
    expect(getByTestId('swarm-found-tokens')).toHaveTextContent('0x5555...5555 and 2 more')
    expect(queryByRole('button', { name: 'Try again' })).toBeNull()
  })
})
