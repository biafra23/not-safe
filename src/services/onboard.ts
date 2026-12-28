import Onboard, { type OnboardAPI } from '@web3-onboard/core'
import type { ChainInfo } from '@safe-global/safe-gateway-typescript-sdk'
import { hexValue } from '@ethersproject/bytes'
import { getAllWallets, getRecommendedInjectedWallets } from '@/hooks/wallets/wallets'
import type { EnvState } from '@/store/settingsSlice'
import { isSwarmChain } from '@/services/ethswarm'
import { APP_NAME, APP_SUBTITLE } from '@/config/constants'

let onboard: OnboardAPI | null = null

export const createOnboard = (
  chainConfigs: ChainInfo[],
  currentChain: ChainInfo,
  rpcConfig: EnvState['rpc'] | undefined,
): OnboardAPI => {
  if (onboard) return onboard

  const wallets = getAllWallets(currentChain)

  // For the networks it knows, Onboard reads the account's balance through the wallet and its ENS name through a
  // public mainnet RPC of its own choice. Mainnet is read from Swarm only, so Onboard must not know it.
  const chains = chainConfigs
    .filter((cfg) => !isSwarmChain(cfg.chainId))
    .map((cfg) => ({
      id: hexValue(parseInt(cfg.chainId)),
      label: cfg.chainName,
      rpcUrl: rpcConfig?.[cfg.chainId],
      token: cfg.nativeCurrency.symbol,
      color: cfg.theme.backgroundColor,
      publicRpcUrl: cfg.publicRpcUri.value,
      blockExplorerUrl: new URL(cfg.blockExplorerUriTemplate.address).origin,
    }))

  onboard = Onboard({
    wallets,

    chains,

    accountCenter: {
      mobile: { enabled: false },
      desktop: { enabled: false },
    },

    notify: {
      enabled: false,
    },

    appMetadata: {
      // Also shown in sentences, where the name alone could be read as a warning
      name: `${APP_NAME} app`,
      icon: location.origin + '/images/logo.png',
      description: APP_SUBTITLE,
      recommendedInjectedWallets: getRecommendedInjectedWallets(),
    },

    connect: {
      removeWhereIsMyWalletWarning: true,
      autoConnectLastWallet: false,
    },
  })

  return onboard
}
