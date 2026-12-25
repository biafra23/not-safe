import { TokenType } from '@safe-global/safe-gateway-typescript-sdk'
import { act, fireEvent, render, waitFor } from '@/tests/test-utils'
import { POLLING_INTERVAL } from '@/config/constants'
import * as useBalances from '@/hooks/useBalances'
import * as web3 from '@/hooks/wallets/web3'
import type { TokenPrice } from '@/services/ethswarm/prices'
import { SwarmProvider } from '@/services/ethswarm/provider'
import { SwarmReader } from '@/services/ethswarm/reader'
import { setSwarmStatus, setFreedomSource } from '@/services/ethswarm/status'
import { formatTime } from '@/services/ethswarm/format'
import AssetsTable from '.'

const sources = { from: 'build', reason: 'this node does not have the catalog' } as const

const base = { block: 200, blockHash: '0x', timestamp: 1_000_000, firstBlock: 1, lastBlock: 300, lastTimestamp: 2 }
const address = (n: number) => `0x${n.toString().padStart(40, '0')}`

const token = (n: number, balance: string) => ({
  tokenInfo: {
    address: address(n),
    name: `Token ${n}`,
    symbol: `T${n}`,
    decimals: 2,
    type: TokenType.ERC20,
    logoUri: '',
  },
  balance,
  fiatBalance: '',
  fiatConversion: '',
})
const balances = [token(1, '300'), token(2, '100'), token(3, '100000'), token(4, '0')]

const prices: Record<string, TokenPrice> = {
  [address(1)]: { usd: 1500, source: 'Chainlink', block: 290, timestamp: 1_400_000 },
  [address(3)]: { usd: 50, source: 'Uniswap', block: 200, timestamp: 1_000_000, proceeds: 20_000 },
}

describe('AssetsTable', () => {
  const getPrice = jest.fn(async (token: string) => prices[token])

  beforeEach(() => {
    getPrice.mockClear()
    jest.spyOn(useBalances, 'default').mockReturnValue({ balances, loading: false })
    setSwarmStatus({ state: 'ready', base, node: 'http://node', sources, failures: {} })
    setFreedomSource(undefined)

    const provider = new SwarmProvider(
      new SwarmReader({ base, rpc: jest.fn(), newestAccount: jest.fn(), ens: jest.fn() }),
    )
    provider.prices.getPrice = getPrice
    jest.spyOn(web3, 'useWeb3ReadOnly').mockReturnValue(provider)
  })

  it('shows what each token is worth, and does not count what its pool could not pay', async () => {
    const { findByText, getByText, getByTestId } = render(<AssetsTable />)

    expect((await findByText('4,500.00 USD')).parentElement).toHaveTextContent(`Chainlink, ${formatTime(1_400_000)}`)
    expect(getByText('No price')).toBeInTheDocument()
    expect(getByText('50,000.00 USD').parentElement).toHaveTextContent('small pool')
    await waitFor(() => expect(getByTestId('swarm-total-value')).toHaveTextContent('Total: 4,500.00 USD'))
    expect(getByTestId('swarm-total-value')).toHaveTextContent('2 of 3 assets not counted')
    expect(getPrice).not.toHaveBeenCalledWith(address(4), expect.anything())
  })

  it('survives losing the values while it is sorted by them', async () => {
    const { findByText, getByText, queryByText, rerender } = render(<AssetsTable />)
    await findByText('4,500.00 USD')
    fireEvent.click(getByText('Value'))

    jest.spyOn(web3, 'useWeb3ReadOnly').mockReturnValue(undefined)
    rerender(<AssetsTable />)

    expect(getByText('Token 1')).toBeInTheDocument()
    expect(queryByText('Value')).not.toBeInTheDocument()
  })

  it('reads a price that failed again with the next poll', async () => {
    jest.useFakeTimers()
    try {
      getPrice.mockImplementationOnce(() => Promise.reject(new Error('chunk not found')))
      const { findByText, queryByText } = render(<AssetsTable />)
      expect(await findByText('Could not be read')).toBeInTheDocument()

      act(() => {
        jest.advanceTimersByTime(POLLING_INTERVAL)
      })
      expect(await findByText('4,500.00 USD')).toBeInTheDocument()
      expect(queryByText('Could not be read')).not.toBeInTheDocument()
    } finally {
      jest.useRealTimers()
    }
  })

  it('has no values on a network that is not read from Swarm', () => {
    jest.spyOn(web3, 'useWeb3ReadOnly').mockReturnValue(undefined)
    const { queryByText } = render(<AssetsTable />)

    expect(queryByText('Token 1')).toBeInTheDocument()
    expect(queryByText('Value')).not.toBeInTheDocument()
  })

  it('reads no prices from a Freedom Browser that the site is not connected to', () => {
    setFreedomSource({ connected: false, isWaiting: false, connect: jest.fn() })
    render(<AssetsTable />)

    expect(getPrice).not.toHaveBeenCalled()
  })
})
