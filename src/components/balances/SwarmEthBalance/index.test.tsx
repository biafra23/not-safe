import { fireEvent, render } from '@/tests/test-utils'
import * as useSafeAddress from '@/hooks/useSafeAddress'
import * as web3 from '@/hooks/wallets/web3'
import { SWARM_GATEWAY } from '@/services/ethswarm'
import type { NewestAccount } from '@/services/ethswarm/client'
import { SwarmProvider } from '@/services/ethswarm/provider'
import { SwarmReader } from '@/services/ethswarm/reader'
import * as settings from '@/store/settingsSlice'
import SwarmEthBalance from '.'

const base = { block: 200, blockHash: '0x', timestamp: 1, firstBlock: 100, lastBlock: 300, lastTimestamp: 1 }

const show = (newest?: NewestAccount) => {
  const provider = new SwarmProvider(
    new SwarmReader({ base, rpc: jest.fn(), ens: jest.fn(), newestAccount: async () => newest }),
  )
  jest.spyOn(web3, 'useWeb3ReadOnly').mockReturnValue(provider)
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

  it('offers mainnet Swarm where the node has no newer one', async () => {
    const setSwarmNode = jest.spyOn(settings, 'setSwarmNode')
    const { findByRole } = show()

    fireEvent.click(await findByRole('button', { name: 'Read from mainnet Swarm' }))
    expect(setSwarmNode).toHaveBeenCalledWith(SWARM_GATEWAY)
  })
})
