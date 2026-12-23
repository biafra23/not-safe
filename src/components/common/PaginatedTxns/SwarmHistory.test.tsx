import { render } from '@/tests/test-utils'
import * as useSafeAddress from '@/hooks/useSafeAddress'
import { setSwarmStatus, type HistoryRange } from '@/services/ethswarm/status'
import SwarmHistory from './SwarmHistory'

const SAFE = '0x0000000000000000000000000000000000005AFE'
const base = {
  block: 2000,
  blockHash: '0x',
  timestamp: 1797530231,
  firstBlock: 1000,
  lastBlock: 2000,
  lastTimestamp: 1797530231,
}

const show = (history: Partial<HistoryRange> = {}, isLoading = false) => {
  const range = {
    safeAddress: SAFE,
    block: 1000,
    timestamp: 1796550000,
    olderCount: 0,
    newerCount: 0,
    received: [],
    ...history,
  }
  setSwarmStatus({ state: 'ready', base, node: 'http://node', failures: {}, history: range })
  return render(<SwarmHistory isLoading={isLoading} />).container
}

describe('SwarmHistory', () => {
  beforeEach(() => {
    jest.spyOn(useSafeAddress, 'default').mockReturnValue(SAFE)
  })

  it('counts the transactions that are older than the blocks on Swarm', () => {
    const container = show({ olderCount: 12 })
    expect(container).toHaveTextContent('covers Dec 6, 2026 to Dec 17, 2026')
    expect(container).toHaveTextContent('12 older transactions of this Safe are not shown, because the blocks on Swarm')
  })

  it('says when older ones are only not loaded, and nothing when there are none', () => {
    expect(show({ olderCount: 1, block: 1500 })).toHaveTextContent(
      '1 older transaction of this Safe is not shown: only',
    )
    expect(show()).not.toHaveTextContent('older transaction')
  })

  it('warns that the state is older than the newest executions', () => {
    expect(show({ newerCount: 3 })).toHaveTextContent('3 transactions were executed after block 2,000')
    expect(show({ olderCount: undefined })).toHaveTextContent('Older transactions are not shown')
  })

  it('lists received ETH', () => {
    const deposit = {
      id: 'a',
      txHash: `0x${'12'.repeat(32)}`,
      from: SAFE,
      value: '100000000000000',
      timestamp: 1797334980,
    }
    const container = show({ received: [deposit] })
    expect(container).toHaveTextContent('Received ETH')
    expect(container).toHaveTextContent('0.0001 ETH')
  })

  it('says what it does while it loads, and does not show the range of another Safe', () => {
    const container = show({ safeAddress: '0x01', olderCount: 12 }, true)
    expect(container).toHaveTextContent('Reading the history from Swarm')
    expect(container).not.toHaveTextContent('older')
  })
})
