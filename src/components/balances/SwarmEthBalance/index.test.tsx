import { cleanup, fireEvent, render } from '@/tests/test-utils'
import * as useSafeAddress from '@/hooks/useSafeAddress'
import * as web3 from '@/hooks/wallets/web3'
import { SWARM_GATEWAY } from '@/services/ethswarm'
import type { NewestAccount } from '@/services/ethswarm/client'
import { SwarmProvider } from '@/services/ethswarm/provider'
import { SwarmReader } from '@/services/ethswarm/reader'
import * as status from '@/services/ethswarm/status'
import * as settings from '@/store/settingsSlice'
import SwarmEthBalance from '.'

const base = {
  ...{ block: 200, blockHash: '0x', timestamp: 1, firstBlock: 100, lastBlock: 300, lastTimestamp: 1 },
  snapshotReason: 'something newer is missing',
}
const sources = { from: 'build', reason: 'this node does not have the catalog' } as const

const show = (newest?: NewestAccount, { node = 'http://node', swarmNode = '' } = {}) => {
  status.setSwarmStatus({ state: 'ready', base, node, sources, failures: {} })
  const provider = new SwarmProvider(
    new SwarmReader({ base, rpc: jest.fn(), ens: jest.fn(), newestAccount: async () => newest }),
  )
  jest.spyOn(web3, 'useWeb3ReadOnly').mockReturnValue(provider)
  jest.spyOn(settings, 'selectSwarmNode').mockReturnValue(swarmNode)
  return render(<SwarmEthBalance />)
}

describe('SwarmEthBalance', () => {
  beforeEach(() => {
    jest.spyOn(useSafeAddress, 'default').mockReturnValue('0x0000000000000000000000000000000000005AFE')
  })

  it('shows a newer balance with its own block', async () => {
    const { findByText } = show({
      block: 310,
      timestamp: 1,
      balance: BigInt('1500000000000000000'),
      isFinal: false,
      isUnchanged: false,
    })

    const alert = (await findByText('1.5 ETH')).parentElement
    expect(alert).toHaveTextContent('at block 310')
    expect(alert).toHaveTextContent('not final yet')
    expect(alert).toHaveTextContent('from block 200')
  })

  it('says how far behind the chain it is', async () => {
    const newest = { block: 310, timestamp: 1, balance: BigInt(1), isFinal: true, isUnchanged: false }
    const { findByText, findByRole, unmount } = show({ ...newest, behind: 135 * 60 })
    expect((await findByText('2 hours behind Ethereum')).parentElement).toHaveTextContent('at block 310')
    expect(await findByRole('alert')).toHaveClass('MuiAlert-standardWarning')
    // Another node may have a newer one
    expect(await findByRole('alert')).toHaveTextContent('The public Swarm gateway may have a newer one.')
    expect(await findByRole('button', { name: 'Use the public gateway' })).toBeVisible()
    unmount()

    const onGateway = show({ ...newest, behind: 135 * 60 }, { node: SWARM_GATEWAY })
    await onGateway.findByText('2 hours behind Ethereum')
    expect(onGateway.queryByRole('button')).toBeNull()
    onGateway.unmount()

    const near = show(newest)
    await near.findByText(/ETH$/)
    expect(near.container).not.toHaveTextContent('behind')
    expect(near.queryByRole('button')).toBeNull()
  })

  it('offers the public gateway where the node has no newer one, and says what it replaces', async () => {
    const setSwarmNode = jest.spyOn(settings, 'setSwarmNode')
    const setFreedomOnly = jest.spyOn(status, 'setFreedomOnly')
    const { container, findByRole } = show(undefined, { swarmNode: 'http://mine' })

    const button = await findByRole('button', { name: 'Use the public gateway' })
    expect(container).toHaveTextContent('saved in the settings in place of http://mine')
    fireEvent.click(button)
    expect(setSwarmNode).toHaveBeenCalledWith(SWARM_GATEWAY)
    expect(setFreedomOnly).toHaveBeenCalledWith(false)
  })

  it('does not say that the choice is saved where nothing is stored', async () => {
    window.history.pushState({}, '', `/bzz/${'a'.repeat(64)}/balances/`)
    try {
      const { container, findByRole } = show(undefined, { swarmNode: 'http://mine' })
      await findByRole('button', { name: 'Use the public gateway' })
      expect(container).toHaveTextContent(
        'and replaces http://mine in the settings, which are kept here only until you load this page again.',
      )
      cleanup()
      const chosenForMe = show(undefined)
      await chosenForMe.findByRole('button', { name: 'Use the public gateway' })
      expect(chosenForMe.container).toHaveTextContent('stays in the settings until you load this page again.')
      expect(container).not.toHaveTextContent('saved')
    } finally {
      window.history.pushState({}, '', '/')
    }
  })

  it('does not offer the gateway when it is the node in use', async () => {
    const { findByText, queryByRole } = show(undefined, { node: SWARM_GATEWAY })
    await findByText(/has no newer ETH balance/)
    expect(queryByRole('button')).toBeNull()
  })
})
