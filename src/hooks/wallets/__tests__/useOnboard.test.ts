import { faker } from '@faker-js/faker'
import type { EIP1193Provider, OnboardAPI, WalletState } from '@web3-onboard/core'
import { localItem } from '@/services/local-storage/local'
import { _forgetAnnouncedWallets, findAnnouncedWallets } from '../announced'
import { _connectLastWallet, getConnectedWallet, switchWallet } from '../useOnboard'

// mock wallets
jest.mock('@/hooks/wallets/wallets', () => ({
  getDefaultWallets: jest.fn(() => []),
  getRecommendedInjectedWallets: jest.fn(() => []),
}))

describe('useOnboard', () => {
  describe('getConnectedWallet', () => {
    it('returns the connected wallet', () => {
      const wallets = [
        {
          label: 'Wallet 1',
          icon: 'wallet1.svg',
          provider: null as unknown as EIP1193Provider,
          chains: [{ id: '0x4' }],
          accounts: [
            {
              address: '0x1234567890123456789012345678901234567890',
              ens: {
                name: 'test.eth',
              },
              uns: null,
              balance: {
                ETH: '0.002346456767547',
              },
            },
          ],
        },
        {
          label: 'Wallet 2',
          icon: 'wallet2.svg',
          provider: null as unknown as EIP1193Provider,
          chains: [{ id: '0x100' }],
          accounts: [
            {
              address: '0x2',
              ens: null,
              uns: null,
              balance: null,
            },
          ],
        },
      ] as unknown as WalletState[]

      expect(getConnectedWallet(wallets)).toEqual({
        label: 'Wallet 1',
        icon: 'wallet1.svg',
        address: '0x1234567890123456789012345678901234567890',
        provider: wallets[0].provider,
        chainId: '4',
        ens: 'test.eth',
        balance: '0.00235 ETH',
      })
    })

    it('should return null if the address is invalid', () => {
      const wallets = [
        {
          label: 'Wallet 1',
          icon: 'wallet1.svg',
          provider: null as unknown as EIP1193Provider,
          chains: [{ id: '0x4' }],
          accounts: [
            {
              address: '0xinvalid',
              ens: null,
              uns: null,
              balance: null,
            },
          ],
        },
      ] as unknown as WalletState[]

      expect(getConnectedWallet(wallets)).toBeNull()
    })
  })

  describe('switchWallet', () => {
    it('should not disconnect non social signer wallets if new wallet connects', async () => {
      const mockNewState = [
        {
          accounts: [
            {
              address: faker.finance.ethereumAddress(),
              ens: undefined,
            },
          ],
          chains: [
            {
              id: '5',
            },
          ],
          label: 'MetaMask',
        },
      ]

      const mockOnboard = {
        state: {
          get: jest.fn().mockReturnValue({
            wallets: [
              {
                accounts: [
                  {
                    address: faker.finance.ethereumAddress(),
                    ens: undefined,
                  },
                ],
                chains: [
                  {
                    id: '5',
                  },
                ],
                label: 'Wallet Connect',
              },
            ],
          }),
        },
        connectWallet: jest.fn().mockResolvedValue(mockNewState),
        disconnectWallet: jest.fn(),
      }

      await switchWallet(mockOnboard as unknown as OnboardAPI)

      expect(mockOnboard.connectWallet).toBeCalled()
      expect(mockOnboard.disconnectWallet).not.toHaveBeenCalled()
    })
  })

  describe('reconnecting the last wallet', () => {
    const request = jest.fn()

    const announce = (rdns: string) => {
      const info = { uuid: rdns, rdns, name: rdns, icon: '' }
      const detail = { info, provider: { request, on: jest.fn() } }
      window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail }))
    }

    const createOnboard = (...labels: string[]) => {
      const state = { wallets: [] as unknown[], walletModules: labels.map((label) => ({ label })) }
      const connect = jest.fn(async () => [])
      const onboard = { state: { get: () => state }, connectWallet: connect } as unknown as OnboardAPI
      return { state, connect, onboard }
    }

    beforeEach(() => {
      request.mockReset().mockResolvedValue(['0x1'])
      findAnnouncedWallets()
      announce('com.last')
      localItem<string>('lastWallet').set('eip6963:com.last')
    })

    afterEach(() => {
      _forgetAnnouncedWallets()
      localItem<string>('lastWallet').remove()
    })

    it('does so once for each network, without asking the user', async () => {
      const { onboard, connect } = createOnboard('com.last')
      await _connectLastWallet(onboard, '1')
      expect(connect).toHaveBeenCalledWith({ autoSelect: { label: 'com.last', disableModals: true } })

      announce('com.other')
      await _connectLastWallet(onboard, '1')
      expect(connect).toHaveBeenCalledTimes(1)
      await _connectLastWallet(onboard, '100')
      expect(connect).toHaveBeenCalledTimes(2)
    })

    it('does not if the wallet gives no accounts, or has no module', async () => {
      request.mockResolvedValue([])
      const locked = createOnboard('com.last')
      await _connectLastWallet(locked.onboard, '1')
      expect(request).toHaveBeenCalledTimes(1)
      expect(locked.connect).not.toHaveBeenCalled()

      localItem<string>('lastWallet').set('Ledger')
      const other = createOnboard('com.last')
      await _connectLastWallet(other.onboard, '1')
      expect(other.connect).not.toHaveBeenCalled()
    })

    it('does not if the user connected one meanwhile', async () => {
      const { onboard, connect, state } = createOnboard('com.last')
      request.mockImplementation(async () => {
        state.wallets.push({})
        return ['0x1']
      })
      await _connectLastWallet(onboard, '1')
      expect(connect).not.toHaveBeenCalled()
    })
  })
})
