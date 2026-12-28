import { Contract, constants } from 'ethers'
import type { Provider } from '@ethersproject/providers'
import { type FunctionFragment, getAddress, hexDataSlice, hexZeroPad } from 'ethers/lib/utils'
import { sameAddress } from './addresses'

/** Where a proxy keeps them, by EIP-1967 */
const IMPLEMENTATION_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc'
const ADMIN_SLOT = '0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103'

const UPGRADE = 'function upgradeTo(address newImplementation)'
const UPGRADE_AND_CALL = 'function upgradeToAndCall(address newImplementation, bytes data) payable'
const ADMIN_UPGRADE = 'function upgrade(address proxy, address implementation)'
const ADMIN_UPGRADE_AND_CALL = 'function upgradeAndCall(address proxy, address implementation, bytes data) payable'

/** Which argument of an upgrade is the new implementation */
const IMPLEMENTATION_ARGUMENT: Record<string, number | undefined> = {
  'upgradeTo(address)': 0,
  'upgradeToAndCall(address,bytes)': 0,
  'upgrade(address,address)': 1,
  'upgradeAndCall(address,address,bytes)': 1,
}

export const getNewImplementation = (fragment: FunctionFragment, args: string[]): string | undefined => {
  const index = IMPLEMENTATION_ARGUMENT[fragment.format()]
  return index === undefined ? undefined : args[index]?.trim()
}

export type ProxyInfo = {
  implementation: string
  /** Who may upgrade it. None where the implementation decides that itself (UUPS) */
  admin?: string
  /** Of the admin, where that is a contract with an owner: a ProxyAdmin */
  adminOwner?: string
  /** Since version 5 of OpenZeppelin's contracts there are only the functions that also call the new implementation */
  isWithCallOnly: boolean
}

const getAddressAt = async (provider: Provider, address: string, slot: string): Promise<string | undefined> => {
  const found = getAddress(hexDataSlice(hexZeroPad(await provider.getStorageAt(address, slot), 32), 12))
  return found === constants.AddressZero ? undefined : found
}

/**
 * For a function that a contract may not have. That it could not be asked is another matter, but ethers gives the same
 * code to every failure of a call that comes without data, with what the node said in `error`. A halt is no answer, as
 * some nodes say so of a call that they could not run
 */
const unlessRefused = (e: Error & { code?: string; error?: Error & { body?: string; data?: unknown } }): undefined => {
  const said = `${e.error?.message ?? ''} ${e.error?.body ?? ''} ${e.error?.data ?? ''}`
  if (e.code !== 'CALL_EXCEPTION' || (e.error && !/revert/i.test(said))) throw e.error ?? e
}

/** Undefined for a contract that is no proxy as EIP-1967 has it */
export const readProxy = async (provider: Provider, address: string): Promise<ProxyInfo | undefined> => {
  const [implementation, admin] = await Promise.all([
    getAddressAt(provider, address, IMPLEMENTATION_SLOT),
    getAddressAt(provider, address, ADMIN_SLOT),
  ])
  if (!implementation) return

  const isContract = !!admin && (await provider.getCode(admin)) !== '0x'
  const abi = ['function owner() view returns (address)', 'function UPGRADE_INTERFACE_VERSION() view returns (string)']
  const [adminOwner, version] = await Promise.all([
    isContract ? new Contract(admin, abi, provider).owner().catch(unlessRefused) : undefined,
    // A proxy with an admin passes nobody else's upgrade on, so there the admin knows
    new Contract(isContract ? admin : address, abi, provider).UPGRADE_INTERFACE_VERSION().catch(unlessRefused),
  ])
  return { implementation, admin, adminOwner, isWithCallOnly: Number.parseInt(version ?? '') >= 5 }
}

export type UpgradeCall = { to: string; functions: string[]; args: string[]; isAllowed: boolean | undefined }

/** How `safeAddress` would upgrade the proxy at `address`. `isAllowed` is undefined where only the implementation knows */
export const getUpgradeCall = (address: string, safeAddress: string, proxy: ProxyInfo): UpgradeCall => {
  const { admin, adminOwner, isWithCallOnly } = proxy
  if (admin && adminOwner && !sameAddress(admin, safeAddress)) {
    const functions = isWithCallOnly ? [ADMIN_UPGRADE_AND_CALL] : [ADMIN_UPGRADE, ADMIN_UPGRADE_AND_CALL]
    return { to: admin, functions, args: [address], isAllowed: sameAddress(adminOwner, safeAddress) }
  }
  const functions = isWithCallOnly ? [UPGRADE_AND_CALL] : [UPGRADE, UPGRADE_AND_CALL]
  return { to: address, functions, args: [], isAllowed: admin ? sameAddress(admin, safeAddress) : undefined }
}
