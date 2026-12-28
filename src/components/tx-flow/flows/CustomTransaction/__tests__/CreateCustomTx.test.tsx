import type { ReactElement } from 'react'
import { fireEvent, render, screen, waitFor } from '@/tests/test-utils'
import userEvent from '@testing-library/user-event'
import CreateCustomTx from '@/components/tx-flow/flows/CustomTransaction/CreateCustomTx'
import * as web3 from '@/hooks/wallets/web3'
import * as proxy from '@/utils/proxy'
import { SafeTxContext } from '@/components/tx-flow/SafeTxProvider'

jest.mock('@/hooks/useChains', () => ({
  useCurrentChain: () => ({ nativeCurrency: { symbol: 'ETH', decimals: 18 } }),
}))

jest.mock('@/hooks/useBalances', () => ({
  __esModule: true,
  default: () => ({
    balances: [
      {
        tokenInfo: { type: 'NATIVE_TOKEN', symbol: 'ETH', decimals: 18 },
        balance: '1000000000000000000',
      },
    ],
    loading: false,
  }),
}))

describe('CreateCustomTx', () => {
  const renderWithSafeTxContext = (ui: ReactElement, { setNonce = jest.fn() }: { setNonce?: jest.Mock } = {}) => {
    return {
      setNonce,
      ...render(
        <SafeTxContext.Provider
          value={{
            safeTx: undefined,
            setSafeTx: jest.fn(),
            safeMessage: undefined,
            setSafeMessage: jest.fn(),
            safeTxError: undefined,
            setSafeTxError: jest.fn(),
            nonce: undefined,
            setNonce,
            nonceNeeded: true,
            setNonceNeeded: jest.fn(),
            safeTxGas: undefined,
            setSafeTxGas: jest.fn(),
            recommendedNonce: undefined,
          }}
        >
          {ui}
        </SafeTxContext.Provider>,
      ),
    }
  }

  it('normalizes calldata before submit', async () => {
    const user = userEvent.setup()
    const onSubmit = jest.fn()

    renderWithSafeTxContext(
      <CreateCustomTx
        params={{
          contractAddress: '',
          value: '0',
          calldata: '0x',
        }}
        onSubmit={onSubmit}
      />,
    )

    await user.type(screen.getByLabelText('Contract address'), '0x1234567890123456789012345678901234567890')
    await user.clear(screen.getByLabelText('Calldata'))
    await user.type(screen.getByLabelText('Calldata'), '  0x1234  ')
    await user.click(screen.getByRole('button', { name: 'Next' }))

    expect(onSubmit).toHaveBeenCalledWith({
      contractAddress: '0x1234567890123456789012345678901234567890',
      value: '0',
      calldata: '0x1234',
      ...{ functionAbi: '', functionSignature: '', functionArgs: [], functionOfArgs: '' },
    })
  })

  it('sets provided tx nonce in context', async () => {
    const onSubmit = jest.fn()
    const { setNonce } = renderWithSafeTxContext(
      <CreateCustomTx
        params={{
          contractAddress: '',
          value: '0',
          calldata: '0x',
        }}
        onSubmit={onSubmit}
        txNonce={42}
      />,
    )

    await waitFor(() => expect(setNonce).toHaveBeenCalledWith(42))
  })

  it('prevents submit with odd-length calldata', async () => {
    const user = userEvent.setup()
    const onSubmit = jest.fn()

    render(
      <CreateCustomTx
        params={{
          contractAddress: '',
          value: '0',
          calldata: '0x',
        }}
        onSubmit={onSubmit}
      />,
    )

    await user.type(screen.getByLabelText('Contract address'), '0x1234567890123456789012345678901234567890')
    await user.clear(screen.getByLabelText('Calldata'))
    await user.type(screen.getByLabelText('Calldata'), '0x123')

    expect(await screen.findByText('Hex data must have even number of characters')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('prevents submit when value exceeds native balance', async () => {
    const user = userEvent.setup()
    const onSubmit = jest.fn()

    render(
      <CreateCustomTx
        params={{
          contractAddress: '',
          value: '0',
          calldata: '0x',
        }}
        onSubmit={onSubmit}
      />,
    )

    await user.type(screen.getByLabelText('Contract address'), '0x1234567890123456789012345678901234567890')
    await user.clear(screen.getByLabelText('Value'))
    await user.type(screen.getByLabelText('Value'), '2')

    expect(await screen.findByText('Insufficient balance')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  describe('with a function', () => {
    const A = '0x1234567890123456789012345678901234567890'
    afterEach(() => {
      jest.restoreAllMocks()
    })

    const setup = () => {
      const onSubmit = jest.fn()
      render(<CreateCustomTx params={{ contractAddress: A, value: '0', calldata: '0x' }} onSubmit={onSubmit} />)
      return { onSubmit, user: userEvent.setup() }
    }
    const fill = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } })
    const next = () => screen.getByRole('button', { name: 'Next' })
    const abi = () => screen.getByLabelText('ABI or function (optional)')

    it('makes the calldata, once all arguments are right', async () => {
      const { onSubmit, user } = setup()
      fill(abi(), 'transfer(address to, uint256 value)')
      fill(screen.getByLabelText('address to'), A)
      expect(next()).toBeDisabled()
      expect(screen.getByLabelText('Calldata')).toHaveValue('0x')

      fill(screen.getByLabelText('uint256 value'), '7')
      const calldata = `0xa9059cbb${A.slice(2).padStart(64, '0')}${'7'.padStart(64, '0')}`
      expect(screen.getByLabelText('Calldata')).toHaveValue(calldata)
      await waitFor(() => expect(next()).toBeEnabled())
      await user.click(next())
      await waitFor(() =>
        expect(onSubmit).toHaveBeenCalledWith({
          ...{ contractAddress: A, value: '0', calldata, functionSignature: '' },
          ...{ functionAbi: 'transfer(address to, uint256 value)', functionArgs: [A, '7'] },
          functionOfArgs: 'function transfer(address to, uint256 value)',
        }),
      )

      // Nothing is left of a call that is no longer complete
      fill(screen.getByLabelText('uint256 value'), '7x')
      expect(screen.getByLabelText('Calldata')).toHaveValue('0x')
      expect(screen.getByText('A whole number is required')).toBeInTheDocument()
      expect(next()).toBeDisabled()
    })

    it('keeps an argument for the same function only, also over text that is none', async () => {
      setup()
      fill(abi(), 'approve(address spender, uint256 x)')
      fill(screen.getByLabelText('address spender'), A)
      fill(abi(), 'approve(address spender, uint256 xy)')
      expect(screen.getByLabelText('address spender')).toHaveValue(A)
      fill(abi(), 'approve(address who, uint256 xy)')
      expect(screen.getByLabelText('address who')).toHaveValue(A)

      fill(abi(), 'approve(')
      fill(abi(), 'transferOwnership(address newOwner)')
      expect(screen.getByLabelText('address newOwner')).toHaveValue('')
      expect(screen.getByLabelText('Calldata')).toHaveValue('0x')
      expect(next()).toBeDisabled()
    })

    it('keeps no argument under the name of another', () => {
      setup()
      fill(abi(), 'move(address from, address to)')
      fill(screen.getByLabelText('address from'), A)
      fill(abi(), 'move(address to, address from)')
      expect(screen.getByLabelText('address from')).toHaveValue('')
      expect(screen.getByLabelText('address to')).toHaveValue('')
    })

    it('keeps no argument under the name of another when the names change one by one', () => {
      setup()
      fill(abi(), 'move(address from, address to)')
      fill(screen.getByLabelText('address from'), A)
      fill(abi(), 'move(address a, address to)')
      expect(screen.getByLabelText('address a')).toHaveValue(A)
      fill(abi(), 'move(address a, address from)')
      fill(abi(), 'move(address to, address from)')
      expect(screen.getByLabelText('address to')).toHaveValue('')
      expect(screen.getByLabelText('address from')).toHaveValue('')
    })

    it('keeps no struct whose parts have other names', () => {
      setup()
      fill(abi(), 'f(tuple(uint256 min, uint256 max) p)')
      fill(screen.getByLabelText('tuple(uint256 min, uint256 max) p'), '["1","9"]')
      fill(abi(), 'f(tuple(uint256 max, uint256 min) p)')
      expect(screen.getByLabelText('tuple(uint256 max, uint256 min) p')).toHaveValue('')
    })

    it('goes on after an argument whose name is a word of Solidity', () => {
      setup()
      const json = (name: string) =>
        JSON.stringify([
          { type: 'function', name: 'f', inputs: [{ name, type: 'uint256' }], outputs: [], stateMutability: 'payable' },
        ])
      fill(abi(), json('memory'))
      fill(screen.getByLabelText('uint256 memory'), '5')
      fill(abi(), json('x'))
      expect(abi()).toHaveValue(json('x'))
    })

    it('keeps no argument without a name for another function', () => {
      setup()
      fill(abi(), 'transfer(address,uint256)')
      fill(screen.getByLabelText('address'), A)
      fill(abi(), 'transfer(address,uint256) payable')
      expect(screen.getByLabelText('address')).toHaveValue(A)
      fill(abi(), 'approve(address,uint256)')
      expect(screen.getByLabelText('address')).toHaveValue('')
    })

    it('refuses value for a function that takes none', async () => {
      setup()
      fill(abi(), '[{"type":"function","name":"stop","inputs":[],"outputs":[],"stateMutability":"nonpayable"}]')
      await waitFor(() => expect(next()).toBeEnabled())
      fill(screen.getByLabelText('Value'), '0.5')
      expect(await screen.findByText(/This function takes no value/)).toBeInTheDocument()
      expect(next()).toBeDisabled()

      // Typed from memory, without the word
      fill(abi(), 'deposit()')
      expect(await screen.findByText(/Fails unless this function is payable/)).toBeInTheDocument()
      await waitFor(() => expect(next()).toBeEnabled())
      fill(abi(), 'deposit() payable')
      expect(screen.queryByText(/Fails unless/)).not.toBeInTheDocument()
    })

    it('leaves nothing of a function that was taken out, and typed calldata alone', async () => {
      const { onSubmit, user } = setup()
      fill(screen.getByLabelText('Calldata'), '0x1234')
      fill(abi(), ' ')
      expect(screen.getByLabelText('Calldata')).toHaveValue('0x1234')

      fill(abi(), 'f(uint256 x)')
      fill(screen.getByLabelText('uint256 x'), '1')
      fill(abi(), 'f(uint256 x) payable')
      expect(screen.getByLabelText('uint256 x')).toHaveValue('1')
      fill(abi(), '')
      fill(screen.getByLabelText('Calldata'), '0xdeadbeef')
      await waitFor(() => expect(next()).toBeEnabled())
      await user.click(next())
      await waitFor(() =>
        expect(onSubmit).toHaveBeenCalledWith({
          ...{ contractAddress: A, value: '0', calldata: '0xdeadbeef' },
          ...{ functionAbi: '', functionSignature: '', functionArgs: [], functionOfArgs: '' },
        }),
      )
    })

    it('fills in the upgrade of a proxy, and keeps the proxy when the function is chosen', async () => {
      const admin = '0x9999999999999999999999999999999999999999'
      const code = jest.fn(async () => '0x')
      jest.spyOn(web3, 'useMultiWeb3ReadOnly').mockReturnValue({ getCode: code } as any)
      jest
        .spyOn(proxy, 'readProxy')
        .mockImplementation(async (_, address) =>
          address === A ? { implementation: A, admin, adminOwner: admin, isWithCallOnly: false } : undefined,
        )
      const { user } = setup()
      expect(await screen.findByTestId('proxy-upgrade')).toHaveTextContent('not this Safe')
      await user.click(screen.getByRole('button', { name: 'Upgrade' }))
      expect(screen.getByLabelText('Contract address')).toHaveValue(admin)

      await user.click(screen.getByLabelText('Function'))
      await user.click(screen.getByRole('option', { name: 'upgrade(address,address)' }))
      expect(screen.getByLabelText('address proxy')).toHaveValue(A)
      fill(screen.getByLabelText('address implementation'), admin)
      expect(await screen.findByText(/There is no contract at the new implementation/)).toBeInTheDocument()
    })
  })
})
