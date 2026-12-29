import { type JsonRpcProvider } from '@ethersproject/providers'
import { constants } from 'ethers'
import { OLD_ADDRESS, SwarmProvider } from '@/services/ethswarm/provider'
import { logError } from '../exceptions'
import ErrorCodes from '../exceptions/ErrorCodes'
import { CUSTOM_REGISTRIES } from './config'
import { customResolveName } from './custom'

type EthersError = Error & {
  reason?: string
}

// ENS domains can have any TLD, so just check that it ends with a dot-separated tld
const DOMAIN_RE = /[^.]+[.][^.]+$/iu

export function isDomain(domain: string): boolean {
  return DOMAIN_RE.test(domain)
}

/** The address of a name, with its block where that is known */
export type ResolvedName = { address: string; block?: number; timestamp?: number }

/** A record that was cleared can be the zero address */
const hasAddress = (address?: string | null): address is string => !!address && address !== constants.AddressZero

/** Undefined where the name has no address, and fails where that is not known */
export const resolveName = async (rpcProvider: JsonRpcProvider, name: string): Promise<ResolvedName | undefined> => {
  try {
    if (rpcProvider instanceof SwarmProvider) {
      const { address, ...at } = await rpcProvider.findAddress(name)
      return hasAddress(address) ? { address, ...at } : undefined
    }

    const chainId = await rpcProvider.getNetwork().then(
      (network) => network.chainId.toString(),
      () => '',
    )
    // Try custom resolvers first
    const address = CUSTOM_REGISTRIES[chainId]
      ? await customResolveName(CUSTOM_REGISTRIES[chainId], rpcProvider, name)
      : await rpcProvider.resolveName(name)
    return hasAddress(address) ? { address } : undefined
  } catch (e) {
    const err = e as EthersError
    // A newer state is waited for
    if (err.name === OLD_ADDRESS) throw e
    logError(ErrorCodes._101, err.reason || err.message)
    // The message of an RPC's error can have its whole request and URL in it, which can have a key
    const hasRequest = /\b(https?|wss?):|requestBody/i.test(err.message)
    throw new Error(err.reason || (hasRequest || !err.message ? 'the network did not answer as expected' : err.message))
  }
}

export const lookupAddress = async (rpcProvider: JsonRpcProvider, address: string): Promise<string | undefined> => {
  try {
    return (await rpcProvider.lookupAddress(address)) || undefined
  } catch (e) {
    const err = e as EthersError
    logError(ErrorCodes._101, err.reason || err.message)
  }
}
