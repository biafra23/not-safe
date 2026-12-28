import type { EthersError } from '@/utils/ethers-utils'
import { ErrorCode } from '@ethersproject/logger'
import { type ConnectedWallet } from '@/hooks/wallets/useOnboard'
import { getWeb3ReadOnly } from '@/hooks/wallets/web3'
import { WALLET_KEYS } from '@/hooks/wallets/consts'
import memoize from 'lodash/memoize'

const isWCRejection = (err: Error): boolean => {
  return /rejected/.test(err?.message)
}

const isEthersRejection = (err: EthersError): boolean => {
  return err.code === ErrorCode.ACTION_REJECTED
}

export const isWalletRejection = (err: EthersError | Error): boolean => {
  return isEthersRejection(err as EthersError) || isWCRejection(err)
}

export const isLedger = (wallet: ConnectedWallet): boolean => {
  return wallet.label.toUpperCase() === WALLET_KEYS.LEDGER
}

export const isHardwareWallet = (wallet: ConnectedWallet): boolean => {
  return [WALLET_KEYS.LEDGER, WALLET_KEYS.TREZOR, WALLET_KEYS.KEYSTONE].includes(
    wallet.label.toUpperCase() as WALLET_KEYS,
  )
}

const NO_CONTRACT = /^0x(ef0100[0-9a-f]{40})?$/i

const getWalletKey = (chainId: string, address: string) => chainId + address

export const isSmartContractWallet = memoize(async (chainId: string, address: string): Promise<boolean> => {
  const provider = getWeb3ReadOnly()

  if (!provider) {
    throw new Error('Provider not found')
  }

  // An account with a key that has set code for itself (EIP-7702) still signs with that key
  try {
    return !NO_CONTRACT.test(await provider.getCode(address))
  } catch (error) {
    // The next try may do
    isSmartContractWallet.cache.delete(getWalletKey(chainId, address))
    throw error
  }
}, getWalletKey)

/* Check if the wallet is unlocked. */
export const isWalletUnlocked = async (walletName: string): Promise<boolean | undefined> => {
  const METAMASK = 'MetaMask'

  // Only MetaMask exposes a method to check if the wallet is unlocked
  if (walletName === METAMASK) {
    if (typeof window === 'undefined' || !window.ethereum?._metamask) return false
    try {
      return await window.ethereum?._metamask.isUnlocked()
    } catch {
      return false
    }
  }
}
