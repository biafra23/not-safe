import { useEffect } from 'react'
import { type EIP1193Provider, type WalletState, type OnboardAPI } from '@web3-onboard/core'
import { type ChainInfo } from '@safe-global/safe-gateway-typescript-sdk'
import { getAddress } from 'ethers/lib/utils'
import useChains, { useCurrentChain } from '@/hooks/useChains'
import ExternalStore from '@/services/ExternalStore'
import { logError, Errors } from '@/services/exceptions'
import { useAppSelector } from '@/store'
import { type EnvState, selectRpc } from '@/store/settingsSlice'
import { formatAmount } from '@/utils/formatNumber'
import { localItem } from '@/services/local-storage/local'
import { isWalletUnlocked } from '@/utils/wallets'
import {
  findAnnouncedWallets,
  findRememberedWallet,
  getAnnouncedWallets,
  isWalletConnectedBefore,
  toRememberedWallet,
  useAnnouncedWallets,
} from './announced'

const WALLETCONNECT = 'WalletConnect'

export type ConnectedWallet = {
  label: string
  chainId: string
  address: string
  ens?: string
  provider: EIP1193Provider
  icon?: string
  balance?: string
}

const { getStore, setStore, useStore } = new ExternalStore<OnboardAPI>()

export const initOnboard = async (
  chainConfigs: ChainInfo[],
  currentChain: ChainInfo,
  rpcConfig: EnvState['rpc'] | undefined,
) => {
  const { createOnboard } = await import('@/services/onboard')
  if (!getStore()) {
    setStore(createOnboard(chainConfigs, currentChain, rpcConfig))
  }
}

// Get the most recently connected wallet address
export const getConnectedWallet = (wallets: WalletState[]): ConnectedWallet | null => {
  if (!wallets) return null

  const primaryWallet = wallets[0]
  if (!primaryWallet) return null

  const account = primaryWallet.accounts[0]
  if (!account) return null

  let balance = ''
  if (account.balance) {
    const tokenBalance = Object.entries(account.balance)[0]
    const token = tokenBalance?.[0] || ''
    const balanceString = tokenBalance?.[1] || ''
    const balanceNumber = parseFloat(balanceString)
    if (Number.isNaN(balanceNumber)) {
      balance = balanceString
    } else {
      const balanceFormatted = formatAmount(balanceNumber)
      balance = `${balanceFormatted} ${token}`
    }
  }

  try {
    const address = getAddress(account.address)
    return {
      label: primaryWallet.label,
      address,
      ens: account.ens?.name,
      chainId: Number(primaryWallet.chains[0].id).toString(10),
      provider: primaryWallet.provider,
      icon: primaryWallet.icon,
      balance,
    }
  } catch (e) {
    logError(Errors._106, e)
    return null
  }
}

const getWalletConnectLabel = async (wallet: ConnectedWallet): Promise<string | undefined> => {
  const UNKNOWN_PEER = 'Unknown'
  const { label } = wallet
  const isWalletConnect = label.startsWith(WALLETCONNECT)
  if (!isWalletConnect) return
  const { connector } = wallet.provider as unknown as any
  const peerWalletV2 = connector.session?.peer?.metadata?.name
  return peerWalletV2 || UNKNOWN_PEER
}

// Detect mobile devices
const isMobile = () => /iPhone|iPad|iPod|Android/i.test(navigator.userAgent)

// Detect injected wallet
const hasInjectedWallet = () => typeof window !== 'undefined' && !!window?.ethereum

let isConnecting = false

// Wrapper that tracks/sets the last used wallet
export const connectWallet = async (
  onboard: OnboardAPI,
  options?: Parameters<OnboardAPI['connectWallet']>[0],
): Promise<WalletState[] | undefined> => {
  if (isConnecting) {
    return
  }

  isConnecting = true

  // On mobile, automatically choose WalletConnect if there is no injected wallet
  if (!options && isMobile() && !hasInjectedWallet() && !getAnnouncedWallets().length) {
    options = {
      autoSelect: WALLETCONNECT,
    }
  }

  let wallets: WalletState[] | undefined

  try {
    wallets = await onboard.connectWallet(options)
  } catch (e) {
    logError(Errors._302, e)
    isConnecting = false

    return
  }

  isConnecting = false

  return wallets
}

export const switchWallet = async (onboard: OnboardAPI) => {
  const oldWalletLabel = getConnectedWallet(onboard.state.get().wallets)?.label
  const newWallets = await connectWallet(onboard)
  const newWalletLabel = newWallets ? getConnectedWallet(newWallets)?.label : undefined

  // If the wallet actually changed we disconnect the old connected wallet.
  if (!newWalletLabel || oldWalletLabel) {
    return
  }

  if (newWalletLabel !== oldWalletLabel && oldWalletLabel) {
    await onboard.disconnectWallet({ label: oldWalletLabel })
  }
}

const lastWalletStorage = localItem<string>('lastWallet')

// The wallet that was tried last, so that another one that announces itself does not start it again
let tried: { onboard?: OnboardAPI; wallet?: string } = {}

export const _connectLastWallet = async (onboard: OnboardAPI, chainId: string) => {
  const isConnected = () => onboard.state.get().wallets.length > 0
  if (isConnected()) return

  const lastWallet = findRememberedWallet(lastWalletStorage.get() || '')
  if (lastWallet) {
    const isAnnounced = typeof lastWallet !== 'string'
    const lastWalletLabel = isAnnounced ? lastWallet.label : lastWallet

    // Without a module for it, Onboard would ask the user to install a wallet
    if (!onboard.state.get().walletModules.some(({ label }) => label === lastWalletLabel)) return

    const wallet = `${chainId}:${toRememberedWallet(lastWalletLabel)}`
    if (tried.onboard === onboard && tried.wallet === wallet) return
    tried = { onboard, wallet }

    const isUnlocked = isAnnounced ? await isWalletConnectedBefore(lastWallet) : await isWalletUnlocked(lastWallet)

    // The user may have connected one meanwhile
    if (isConnected()) return

    if (isUnlocked === true || isUnlocked === undefined) {
      connectWallet(onboard, {
        autoSelect: { label: lastWalletLabel, disableModals: isUnlocked || false },
      })
    }
  }
}

const saveLastWallet = (walletLabel: string) => {
  lastWalletStorage.set(toRememberedWallet(walletLabel))
}

// Disable/enable wallets according to chain
export const useInitOnboard = () => {
  const { configs } = useChains()
  const chain = useCurrentChain()
  const onboard = useStore()
  const customRpc = useAppSelector(selectRpc)
  const announcedWallets = useAnnouncedWallets()

  useEffect(findAnnouncedWallets, [])

  useEffect(() => {
    if (configs.length > 0 && chain) {
      void initOnboard(configs, chain, customRpc)
    }
  }, [configs, chain, customRpc])

  // Disable unsupported wallets on the current chain
  useEffect(() => {
    if (!onboard || !chain) return

    const enableWallets = async () => {
      const { getSupportedWallets } = await import('@/hooks/wallets/wallets')
      const supportedWallets = getSupportedWallets(chain)
      onboard.state.actions.setWalletModules(supportedWallets)
    }

    enableWallets().then(() => {
      // Reconnect last wallet
      _connectLastWallet(onboard, chain.chainId)
    })
    // The list of wallets and the one to reconnect depend on who has announced itself
  }, [chain, onboard, announcedWallets])

  // Track connected wallet
  useEffect(() => {
    let lastConnectedWallet = ''
    if (!onboard) return

    const walletSubscription = onboard.state.select('wallets').subscribe((wallets) => {
      const newWallet = getConnectedWallet(wallets)
      if (newWallet) {
        if (newWallet.label !== lastConnectedWallet) {
          lastConnectedWallet = newWallet.label
          saveLastWallet(lastConnectedWallet)
        }
      } else if (lastConnectedWallet) {
        lastConnectedWallet = ''
        saveLastWallet(lastConnectedWallet)
      }
    })

    return () => {
      walletSubscription.unsubscribe()
    }
  }, [onboard])
}

export default useStore
