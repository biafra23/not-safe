import { TREZOR_APP_URL, TREZOR_EMAIL, WC_PROJECT_ID } from '@/config/constants'
import type { RecommendedInjectedWallets, WalletInit } from '@web3-onboard/common/dist/types.d'
import type { ChainInfo } from '@safe-global/safe-gateway-typescript-sdk'

import coinbaseModule from '@web3-onboard/coinbase'
// Its version is fixed, as from 2.11 on it lists announced wallets itself, which `announced.ts` does here (`disable6963Support`)
import injectedWalletModule, { ProviderLabel } from '@web3-onboard/injected-wallets'
import injectedWallets from '@web3-onboard/injected-wallets/dist/wallets'
import keystoneModule from '@web3-onboard/keystone/dist/index'
import ledgerModule from '@web3-onboard/ledger/dist/index'
import trezorModule from '@web3-onboard/trezor'
import walletConnect from '@web3-onboard/walletconnect'

import { isSwarmChain } from '@/services/ethswarm'
import { announcedWalletModule } from './announced'
import { CGW_NAMES, WALLET_KEYS } from './consts'

const prefersDarkMode = (): boolean => {
  return window?.matchMedia('(prefers-color-scheme: dark)')?.matches
}

const walletConnectV2 = (chain: ChainInfo): WalletInit => {
  // WalletConnect v2 requires a project ID
  if (!WC_PROJECT_ID) {
    return () => null
  }

  return walletConnect({
    version: 2,
    projectId: WC_PROJECT_ID,
    qrModalOptions: {
      themeVariables: {
        '--wcm-z-index': '1302',
      },
      themeMode: prefersDarkMode() ? 'dark' : 'light',
    },
    requiredChains: [parseInt(chain.chainId)],
    dappUrl: location.origin,
  })
}

const ledger = (): WalletInit => {
  return ledgerModule()
}

/** Where in `window` Onboard looks for each wallet */
const INJECTED_PLACES: Record<string, string> = {
  ...Object.fromEntries(injectedWallets.map(({ label, injectedNamespace }) => [label, injectedNamespace])),
  // Seen by another place, but this is where it is taken from
  [ProviderLabel.Core]: 'ethereum',
}

const WALLET_MODULES: { [key in WALLET_KEYS]: (chain: ChainInfo) => WalletInit } = {
  [WALLET_KEYS.INJECTED]: () => announcedWalletModule(injectedWalletModule(), INJECTED_PLACES),
  [WALLET_KEYS.WALLETCONNECT_V2]: (chain) => walletConnectV2(chain),
  [WALLET_KEYS.COINBASE]: () => coinbaseModule({ darkMode: prefersDarkMode() }),
  [WALLET_KEYS.LEDGER]: () => ledger(),
  [WALLET_KEYS.TREZOR]: () => trezorModule({ appUrl: TREZOR_APP_URL, email: TREZOR_EMAIL }),
  [WALLET_KEYS.KEYSTONE]: () => keystoneModule(),
}

/** Nothing can be signed with them where the network is read from Swarm: Onboard needs an RPC for that */
const HARDWARE_WALLETS: string[] = [WALLET_KEYS.LEDGER, WALLET_KEYS.TREZOR, WALLET_KEYS.KEYSTONE]

export const getAllWallets = (chain: ChainInfo): WalletInit[] => {
  return Object.values(WALLET_MODULES).map((module) => module(chain))
}

export const getRecommendedInjectedWallets = (): RecommendedInjectedWallets[] => {
  return [{ name: ProviderLabel.MetaMask, url: 'https://metamask.io' }]
}

export const isWalletSupported = (disabledWallets: string[], walletLabel: string): boolean => {
  const legacyWalletName = CGW_NAMES?.[walletLabel.toUpperCase() as WALLET_KEYS]
  return !disabledWallets.includes(legacyWalletName || walletLabel)
}

export const getSupportedWallets = (chain: ChainInfo): WalletInit[] => {
  const enabledWallets = Object.entries(WALLET_MODULES).filter(
    ([key]) =>
      isWalletSupported(chain.disabledWallets, key) && !(isSwarmChain(chain.chainId) && HARDWARE_WALLETS.includes(key)),
  )

  if (enabledWallets.length === 0) {
    return [WALLET_MODULES.INJECTED(chain)]
  }

  return enabledWallets.map(([, module]) => module(chain))
}
