import { getSupportedSigningMethods, switchWalletChain } from '@/services/tx/tx-sender/sdk'

describe('getSupportedSigningMethods', () => {
  it('should return `eth_signTypedData` for older Safes', () => {
    const result = getSupportedSigningMethods('1.0.0')

    expect(result).toEqual(['eth_signTypedData'])
  })

  it("should return `eth_signTypedData` for unsupported contracts (backend returns `SafeInfo['version']` as `null`)", () => {
    const result = getSupportedSigningMethods(null)

    expect(result).toEqual(['eth_signTypedData'])
  })

  it('should generally return `eth_signTypedData` and `eth_sign` for newer Safes', () => {
    const result = getSupportedSigningMethods('1.3.0')

    expect(result).toEqual(['eth_signTypedData', 'eth_sign'])
  })
})

describe('switchWalletChain where the network is read from Swarm', () => {
  const setup = (label: string, request: jest.Mock) => {
    const listeners: Array<(wallets: unknown) => void> = []
    let wallets = [
      { label, accounts: [{ address: `0x${'1'.repeat(40)}` }], chains: [{ id: '0x64' }], provider: { request } },
    ]
    const onboard = {
      setChain: jest.fn(),
      disconnectWallet: jest.fn(),
      state: {
        get: () => ({ wallets }),
        // It says nothing of what was before
        select: () => ({ subscribe: (f: (typeof listeners)[0]) => (listeners.push(f), { unsubscribe: jest.fn() }) }),
      },
    }
    const move = () => {
      wallets = [{ ...wallets[0], chains: [{ id: '0x1' }] }]
      listeners.forEach((listener) => listener(wallets))
    }
    return { onboard: onboard as any, move }
  }

  it('sees the switch whether it is heard of before or after the answer', async () => {
    const request = jest.fn()
    const before = setup('MetaMask', request)
    request.mockImplementationOnce(async () => before.move())
    await expect(switchWalletChain(before.onboard, '1')).resolves.toMatchObject({ chainId: '1' })

    const after = setup('MetaMask', request)
    request.mockImplementationOnce(async () => void setTimeout(after.move))
    await expect(switchWalletChain(after.onboard, '1')).resolves.toMatchObject({ chainId: '1' })
    expect(after.onboard.setChain).not.toHaveBeenCalled()
  })

  it('leaves a hardware wallet connected, and says that it cannot be used', async () => {
    const { onboard } = setup('Ledger', jest.fn())
    await expect(switchWalletChain(onboard, '1')).rejects.toThrow('through MetaMask')
    expect(onboard.disconnectWallet).not.toHaveBeenCalled()
  })
})
