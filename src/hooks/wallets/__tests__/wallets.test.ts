import type { ChainInfo } from '@safe-global/safe-gateway-typescript-sdk'
import { getSupportedWallets } from '../wallets'

const mockModule = (label: string) => () => label
jest.mock('@web3-onboard/injected-wallets', () => ({ __esModule: true, default: () => () => [], ProviderLabel: {} }))
jest.mock('@web3-onboard/coinbase', () => ({ __esModule: true, default: () => mockModule('coinbase') }))
jest.mock('@web3-onboard/keystone/dist/index', () => ({ __esModule: true, default: () => mockModule('keystone') }))
jest.mock('@web3-onboard/ledger/dist/index', () => ({ __esModule: true, default: () => mockModule('ledger') }))
jest.mock('@web3-onboard/trezor', () => ({ __esModule: true, default: () => mockModule('trezor') }))
jest.mock('@web3-onboard/walletconnect', () => ({ __esModule: true, default: () => mockModule('walletconnect') }))

const getNames = (chainId: string) =>
  getSupportedWallets({ chainId, disabledWallets: [] } as unknown as ChainInfo)
    .map((init) => init({} as any))
    .flat()

describe('getSupportedWallets', () => {
  beforeAll(() => {
    window.matchMedia = jest.fn()
  })

  it('offers no hardware wallet where the network is read from Swarm', () => {
    expect(getNames('1')).toContain('coinbase')
    expect(getNames('1').filter((name) => /ledger|trezor|keystone/.test(String(name)))).toEqual([])
    expect(getNames('100')).toEqual(expect.arrayContaining(['ledger', 'trezor', 'keystone']))
  })
})
