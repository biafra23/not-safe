import { fireEvent, render, waitFor } from '@/tests/test-utils'
import { getSafeSDKAndImplementation } from '@/hooks/coreSDK/useInitSafeCoreSDK'
import * as useChainId from '@/hooks/useChainId'
import * as useChains from '@/hooks/useChains'
import * as web3 from '@/hooks/wallets/web3'
import type { ChainInfo } from '@safe-global/safe-gateway-typescript-sdk'
import type { RootState } from '@/store'
import SetAddressStep from '.'

jest.mock('@/hooks/coreSDK/useInitSafeCoreSDK', () => ({
  ...jest.requireActual('@/hooks/coreSDK/useInitSafeCoreSDK'),
  getSafeSDKAndImplementation: jest.fn(),
}))

jest.mock('@/components/common/NetworkSelector', () => () => null)

const ADDED = '0x000000000000000000000000000000000000dEaD'
const OTHER = '0x1111111111111111111111111111111111111111'

describe('SetAddressStep', () => {
  const push = jest.fn()
  const onSubmit = jest.fn()

  beforeEach(() => {
    jest.clearAllMocks()
    jest.mocked(getSafeSDKAndImplementation).mockResolvedValue({} as any)
    setChain('1', 'eth')
    jest.spyOn(web3, 'useWeb3ReadOnly').mockReturnValue({} as ReturnType<typeof web3.useWeb3ReadOnly>)
  })

  const getStep = () => (
    <SetAddressStep data={{ name: 'Mine', address: '' }} onSubmit={onSubmit} onBack={jest.fn()} setStep={jest.fn()} />
  )

  const setChain = (chainId: string, shortName: string) => {
    jest.spyOn(useChainId, 'default').mockReturnValue(chainId)
    const chain = { chainId, shortName, chainName: shortName, features: [] }
    jest.spyOn(useChains, 'useCurrentChain').mockReturnValue(chain as unknown as ChainInfo)
  }

  const enter = (address: string) => {
    const result = render(getStep(), {
      routerProps: { push },
      initialReduxState: {
        addedSafes: { '1': { [ADDED]: { owners: [], threshold: 1 } } },
      } as unknown as Partial<RootState>,
    })
    fireEvent.change(result.getByLabelText('Safe Account'), { target: { value: address } })
    return result
  }

  it.each([ADDED, `eth:${ADDED}`, ADDED.toLowerCase()])('opens a Safe that is already added: %s', async (address) => {
    const { findByText, getByText, getByLabelText, queryByText } = enter(address)
    expect(await findByText('You’ve already added this Safe.')).toBeInTheDocument()
    expect(queryByText('Next')).toBeNull()
    expect(getByLabelText('Name')).toBeDisabled()

    await waitFor(() => expect(getByText('Open Safe')).toBeEnabled())
    fireEvent.click(getByText('Open Safe'))
    await waitFor(() => expect(push).toHaveBeenCalledWith({ pathname: '/balances', query: { safe: `eth:${ADDED}` } }))
    expect(onSubmit).not.toHaveBeenCalled()
    expect(getSafeSDKAndImplementation).not.toHaveBeenCalled()
  })

  it('goes on with another one', async () => {
    const { getByText, queryByText } = enter(OTHER)
    await waitFor(() => expect(getByText('Next')).toBeEnabled())
    expect(queryByText('You’ve already added this Safe.')).toBeNull()
    fireEvent.click(getByText('Next'))
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith({ name: 'Mine', address: OTHER }))
    expect(push).not.toHaveBeenCalled()
  })

  it('offers to open it after a change to the network where it is added', async () => {
    setChain('100', 'gno')
    jest.mocked(getSafeSDKAndImplementation).mockRejectedValue(new Error('no Safe'))
    const { getByText, getByLabelText, findAllByText, rerender } = enter(ADDED)
    await findAllByText(/not a valid Safe Account address/)
    expect(getByText('Next')).toBeDisabled()

    setChain('1', 'eth')
    rerender(getStep())
    await waitFor(() => expect(getByText('Open Safe')).toBeEnabled())
    await waitFor(() => expect(getByLabelText('Safe Account')).toBeValid())
    fireEvent.click(getByText('Open Safe'))
    expect(push).toHaveBeenCalledWith({ pathname: '/balances', query: { safe: `eth:${ADDED}` } })
  })

  it('offers the same for an address that was entered with the prefix of that network', async () => {
    setChain('100', 'gno')
    const { getByText, getByLabelText, findAllByText, rerender } = enter(`eth:${ADDED}`)
    await findAllByText(/doesn't match the current chain/)

    setChain('1', 'eth')
    rerender(getStep())
    await waitFor(() => expect(getByText('Open Safe')).toBeEnabled())
    await waitFor(() => expect(getByLabelText('Safe Account')).toBeValid())
    fireEvent.click(getByText('Open Safe'))
    expect(push).toHaveBeenCalledWith({ pathname: '/balances', query: { safe: `eth:${ADDED}` } })
  })

  it('goes on without the prefix after a change to its network', async () => {
    setChain('100', 'gno')
    const { getByText, getByLabelText, findAllByText, rerender } = enter(`eth:${OTHER}`)
    await findAllByText(/doesn't match the current chain/)

    // The network is there before the connection to it
    setChain('1', 'eth')
    jest.mocked(getSafeSDKAndImplementation).mockRejectedValue(new Error('of the network before'))
    rerender(getStep())
    await findAllByText(/could not be loaded/)
    expect(getByText('Next')).toBeDisabled()

    jest.mocked(getSafeSDKAndImplementation).mockResolvedValue({} as any)
    jest.spyOn(web3, 'useWeb3ReadOnly').mockReturnValue({ isNew: true } as any)
    rerender(getStep())
    await waitFor(() => expect(getByText('Next')).toBeEnabled())
    fireEvent.click(getByText('Next'))
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith({ name: 'Mine', address: OTHER }))
  })
})
