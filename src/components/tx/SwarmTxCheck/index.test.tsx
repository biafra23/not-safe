import { act, fireEvent, render, waitFor } from '@/tests/test-utils'
import * as useChainId from '@/hooks/useChainId'
import * as web3 from '@/hooks/wallets/web3'
import type { SwarmBase } from '@/services/ethswarm/client'
import { SwarmProvider } from '@/services/ethswarm/provider'
import { setSwarmStatus, setUpdateNow, type SwarmStatus } from '@/services/ethswarm/status'
import * as swarmCheck from '@/services/tx/tx-sender/swarmCheck'
import SwarmTxCheck from '.'

const now = () => Math.floor(Date.now() / 1000)
const toReady = (timestamp: number): SwarmStatus => ({
  state: 'ready',
  node: 'http://node',
  failures: {},
  sources: { from: 'build', reason: '' },
  base: { block: 200, blockHash: `0x${timestamp}`, timestamp, firstBlock: 1, lastBlock: 2 } as SwarmBase,
})

describe('SwarmTxCheck', () => {
  const find = jest.spyOn(swarmCheck, 'findRecentState')
  const provider = Object.create(SwarmProvider.prototype)

  beforeEach(() => {
    find.mockReset().mockResolvedValue(provider)
    jest.spyOn(web3, 'useWeb3ReadOnly').mockReturnValue(provider)
    jest.spyOn(useChainId, 'default').mockReturnValue('1')
    setUpdateNow(undefined)
  })
  afterAll(() => {
    setSwarmStatus(undefined)
    jest.restoreAllMocks()
  })

  it('looks for the newest state, says so where the known one is too old, and lets the user try again', async () => {
    act(() => setSwarmStatus(toReady(now() - 600)))
    let fail = (_: Error) => {}
    find.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)))
    const { getByTestId, queryByTestId, getByText } = render(<SwarmTxCheck />)
    expect(getByTestId('swarm-looking')).toHaveTextContent('Looking for the newest state')
    expect(queryByTestId('swarm-stale')).toBeNull()

    await act(async () => fail(new Error('it did not answer')))
    expect(getByTestId('swarm-stale')).toHaveTextContent('Cannot be signed now: it did not answer.')

    find.mockReturnValueOnce(new Promise(() => {}))
    fireEvent.click(getByText('Try again'))
    expect(getByTestId('swarm-looking')).toBeInTheDocument()
    expect(find).toHaveBeenCalledTimes(2)

    act(() => setSwarmStatus(toReady(now())))
    await waitFor(() => expect(queryByTestId('swarm-looking')).toBeNull())
    expect(queryByTestId('swarm-stale')).toBeNull()
  })

  it('stays there while the page connects again', async () => {
    act(() => setSwarmStatus({ state: 'connecting' }))
    jest.spyOn(web3, 'useWeb3ReadOnly').mockReturnValue(undefined)
    find.mockReturnValueOnce(new Promise(() => {}))
    const { getByTestId } = render(<SwarmTxCheck />)
    expect(getByTestId('swarm-looking')).toHaveTextContent('not connected to Swarm')
  })

  it('shows nothing on another network', () => {
    jest.spyOn(useChainId, 'default').mockReturnValue('100')
    const { container } = render(<SwarmTxCheck />)
    expect(container).toBeEmptyDOMElement()
    expect(find).not.toHaveBeenCalled()
  })
})
