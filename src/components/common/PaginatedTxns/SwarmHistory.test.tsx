import { fireEvent, render, waitFor } from '@/tests/test-utils'
import * as swarmHistory from '@/hooks/useSwarmHistory'
import type { HistoryItem, HistoryLoader, HistoryState } from '@/services/ethswarm/historyLoader'
import { setSwarmStatus } from '@/services/ethswarm/status'
import { SwarmProvider } from '@/services/ethswarm/provider'
import * as web3 from '@/hooks/wallets/web3'
import SwarmHistory from './SwarmHistory'

const OTHER = '0x0000000000000000000000000000000000000099'
const SAFE = '0x0000000000000000000000000000000000005AFE'
const DAY = 24 * 60 * 60
const base = {
  block: 2000,
  blockHash: '0x',
  timestamp: 1797530231,
  firstBlock: 1000,
  lastBlock: 2000,
  lastTimestamp: 1797530231,
}

const received = (id: string, timestamp: number): HistoryItem => ({
  ...{ id, timestamp, kind: 'transfer', txHash: `0x${'12'.repeat(32)}`, block: 1, sender: OTHER },
  transfers: [{ type: 'eth', from: OTHER, to: SAFE, value: '100000000000000' }],
})

const loadMore = jest.fn()
const loadMissing = jest.fn()

const show = (state: Partial<HistoryState> = {}) => {
  setSwarmStatus({ state: 'ready', base, node: 'http://node', failures: {} })
  jest.spyOn(swarmHistory, 'useSwarmHistoryState').mockReturnValue({
    safeAddress: SAFE,
    loader: { loadMore, loadMissing } as unknown as HistoryLoader,
    state: { items: [], isLoading: false, hasMore: false, missing: [], newerCount: 0, unreadableCount: 0, ...state },
  })
  return render(<SwarmHistory />)
}

describe('SwarmHistory', () => {
  it('lists the items under their days', () => {
    const items = [received('a', 1797334980), received('b', 1797334970), received('c', 1797334980 - DAY)]
    const { container, getAllByTestId } = show({ items })
    expect(getAllByTestId('transaction-item')).toHaveLength(3)
    expect(container).toHaveTextContent('Received')
    expect(container.textContent?.match(/Dec \d+, 2026/g)).toHaveLength(2)
  })

  it('loads more when asked to, and says how much there is', () => {
    const { container, getByText } = show({
      ...{ hasMore: true, fromBlock: 1500, olderCount: 1 },
      items: [received('a', 1797334980)],
    })
    expect(container).toHaveTextContent('Shown back to Dec 15, 2026')
    expect(container).toHaveTextContent('This Safe executed 1 more transaction before')
    fireEvent.click(getByText('Show older transactions'))
    expect(loadMore).toHaveBeenCalledTimes(1)
  })

  it('says where the history starts, and what is before or missing', async () => {
    const blockTime = jest.fn(async (block: number) => {
      if (block === 1100) throw new Error('not on this node')
      return 1796515200 + block
    })
    const provider = Object.assign(Object.create(SwarmProvider.prototype), { blockTime })
    jest.spyOn(web3, 'useMultiWeb3ReadOnly').mockReturnValue(provider)
    const missing = [
      { block: 1200, slot: 1, isOnNode: true },
      { block: 1100, slot: 1, isOnNode: false },
    ]
    const { container, getByText } = show({ fromBlock: 1000, olderCount: 12, missing })
    await waitFor(() => expect(container).toHaveTextContent(/since block 1,000 \(Dec \d, 2026, \d+:\d+ [AP]M \S+\)/))
    expect(container).toHaveTextContent('12 transactions before what is shown')
    expect(container).toHaveTextContent(
      'the blocks could not be read from this Swarm node (1,100 (time not known) to 1,200 (Dec',
    )
    expect(container).toHaveTextContent('No transactions in this period')
    expect(container).not.toHaveTextContent('Show older transactions')
    fireEvent.click(getByText('Try again'))
    expect(loadMissing).toHaveBeenCalledTimes(1)

    const outOfReach = show({ fromBlock: 1000, missing: missing.slice(1) }).container
    expect(outOfReach).not.toHaveTextContent('Try again')
  })

  it('says that an event of the Safe cannot be shown', () => {
    expect(show({ unreadableCount: 1 }).container).toHaveTextContent('1 event that this Safe logged cannot be shown')
  })

  it('warns that the state is older than the newest executions', () => {
    expect(show({ newerCount: 3 }).container).toHaveTextContent('3 transactions were executed after block 2,000')
  })

  it('offers to go on after an error', () => {
    const { container } = show({ hasMore: true, error: new Error('timeout') })
    expect(container).toHaveTextContent('could not be read further: timeout')
    expect(container).toHaveTextContent('Try again')
  })
})
