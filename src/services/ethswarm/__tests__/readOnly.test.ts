import { READ_ONLY_MESSAGE, assertNotFromSwarm, assertNotReadOnly, isReadOnlyChain, isSwarmChain } from '..'
import { assertWalletChain } from '@/services/tx/tx-sender/sdk'
import { getPatchedSignerProvider } from '@/hooks/useIsValidExecution'
import { createOnboard } from '@/services/onboard'
import getChainsConfig from '@/config/supportedChains'

const mockOnboardInit = jest.fn((_options: { chains: { id: string }[] }) => ({}))
jest.mock('@web3-onboard/core', () => ({
  __esModule: true,
  default: (options: { chains: { id: string }[] }) => mockOnboardInit(options),
}))
jest.mock('@/hooks/wallets/wallets', () => ({ getAllWallets: () => [], getRecommendedInjectedWallets: () => [] }))

describe('mainnet is read-only and read from Swarm', () => {
  it('is only about mainnet', () => {
    expect(isSwarmChain('1')).toBe(true)
    expect(isSwarmChain('11155111')).toBe(false)
    expect(isSwarmChain(undefined)).toBe(false)
    expect(() => assertNotReadOnly('1')).toThrow(READ_ONLY_MESSAGE)
    expect(() => assertNotReadOnly('100')).not.toThrow()
  })

  it('is so unless the build says otherwise', () => {
    expect(isReadOnlyChain('1')).toBe(true)
    process.env.NEXT_PUBLIC_SWARM_SIGNING = 'true'
    try {
      expect(isReadOnlyChain('1')).toBe(false)
      expect(() => assertNotReadOnly('1')).not.toThrow()
      expect(() => assertNotFromSwarm('1')).toThrow('Not available')
      expect(() => assertNotFromSwarm('100')).not.toThrow()
    } finally {
      delete process.env.NEXT_PUBLIC_SWARM_SIGNING
    }
    expect(() => assertNotFromSwarm('1')).toThrow(READ_ONLY_MESSAGE)
  })

  it('refuses a signer on mainnet even for a wallet on mainnet', async () => {
    const onboard = { state: { get: jest.fn() } } as any
    await expect(assertWalletChain(onboard, '1')).rejects.toThrow(READ_ONLY_MESSAGE)
    expect(onboard.state.get).not.toHaveBeenCalled()
  })

  it('never checks an execution through the wallet, even if the wallet is on mainnet', async () => {
    const request = jest.fn()
    const readOnlyProvider = { send: jest.fn().mockResolvedValue('0x01') } as any
    const provider = getPatchedSignerProvider({ chainId: '1', provider: { request } } as any, '1', readOnlyProvider)

    await expect(provider.send('eth_call', [{}])).resolves.toBe('0x01')
    expect(request).not.toHaveBeenCalledWith(expect.objectContaining({ method: 'eth_call' }))
  })

  it('does not tell Onboard about mainnet, for which it would use an RPC of its own', () => {
    const chains = getChainsConfig()
    createOnboard(chains, chains[0], {})

    const ids = mockOnboardInit.mock.calls[0][0].chains.map(({ id }) => id)
    expect(ids).toHaveLength(chains.length - 1)
    expect(ids).not.toContain('0x1')
  })
})
