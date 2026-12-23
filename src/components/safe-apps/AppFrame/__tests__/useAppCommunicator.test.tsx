import type { MutableRefObject } from 'react'
import { renderHook } from '@/tests/test-utils'
import useAppCommunicator from '../useAppCommunicator'
import { createSafeAppsWeb3Provider, useWeb3ReadOnly } from '@/hooks/wallets/web3'
import { SwarmProvider } from '@/services/ethswarm/provider'
import { SwarmReader } from '@/services/ethswarm/reader'

jest.mock('@/hooks/wallets/web3', () => ({
  createSafeAppsWeb3Provider: jest.fn(),
  useWeb3ReadOnly: jest.fn(),
}))

describe('useAppCommunicator', () => {
  const createSafeAppsWeb3ProviderMock = createSafeAppsWeb3Provider as jest.MockedFunction<
    typeof createSafeAppsWeb3Provider
  >

  const chain = {
    chainId: '137',
    rpcUri: { value: 'https://polygon-mainnet.infura.io/v3/' },
    publicRpcUri: { value: 'https://polygon-bor-rpc.publicnode.com' },
  }

  const iframeRef = {
    current: document.createElement('iframe'),
  } as MutableRefObject<HTMLIFrameElement | null>

  const handlers = {
    onConfirmTransactions: jest.fn(),
    onSignMessage: jest.fn(),
    onGetTxBySafeTxHash: jest.fn(),
    onGetEnvironmentInfo: jest.fn(),
    onGetSafeBalances: jest.fn(),
    onGetSafeInfo: jest.fn(),
    onGetChainInfo: jest.fn(),
    onGetPermissions: jest.fn(),
    onSetPermissions: jest.fn(),
    onRequestAddressBook: jest.fn(),
    onSetSafeSettings: jest.fn(),
    onGetOffChainSignature: jest.fn(),
  } as any

  beforeEach(() => {
    createSafeAppsWeb3ProviderMock.mockReset()
  })

  it('uses chain public RPC when no custom RPC is set', () => {
    renderHook(() => useAppCommunicator(iframeRef, undefined, chain as any, handlers))

    expect(createSafeAppsWeb3ProviderMock).toHaveBeenLastCalledWith(chain.publicRpcUri.value)
  })

  it('uses the user-provided RPC when present', () => {
    renderHook(() => useAppCommunicator(iframeRef, undefined, chain as any, handlers), {
      initialReduxState: {
        settings: {
          env: {
            rpc: {
              [chain.chainId]: 'https://my.custom.rpc.example',
            },
          },
        },
      } as any,
    })

    expect(createSafeAppsWeb3ProviderMock).toHaveBeenLastCalledWith('https://my.custom.rpc.example')
  })

  it('reads mainnet through the Swarm provider, not through an RPC', () => {
    const base = { block: 1, blockHash: '0x', timestamp: 1, firstBlock: 1, lastBlock: 1, lastTimestamp: 1 }
    const provider = new SwarmProvider(
      new SwarmReader({ base, rpc: jest.fn(), newestAccount: jest.fn(), ens: jest.fn() }),
    )
    const createForSafeApps = jest.spyOn(provider, 'createForSafeApps')
    ;(useWeb3ReadOnly as jest.Mock).mockReturnValue(provider)
    const mainnet = { ...chain, chainId: '1' } as any
    renderHook(() => useAppCommunicator(iframeRef, undefined, mainnet, handlers))

    expect(createSafeAppsWeb3ProviderMock).not.toHaveBeenCalled()
    // Not the one that the wallet itself reads through
    expect(createForSafeApps).toHaveBeenCalled()
  })
})
