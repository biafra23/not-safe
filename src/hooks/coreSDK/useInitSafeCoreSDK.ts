import { useEffect, useState } from 'react'
import {
  getSafeImplementation as getStoredImplementation,
  initSafeSDK,
  setSafeImplementation,
  setSafeSDK,
} from '@/hooks/coreSDK/safeCoreSDK'
import { trackError } from '@/services/exceptions'
import ErrorCodes from '@/services/exceptions/ErrorCodes'
import { useAppDispatch } from '@/store'
import { showNotification } from '@/store/notificationsSlice'
import { useMultiWeb3ReadOnly } from '@/hooks/wallets/web3'
import { asError } from '@/services/exceptions/utils'
import useSafeAddress from '@/hooks/useSafeAddress'
import { bytes32ToAddress } from '@/utils/addresses'
import type Safe from '@safe-global/protocol-kit'
import type { Provider } from '@ethersproject/providers'
import { ethers } from 'ethers'
import useChainId from '@/hooks/useChainId'
import { useCurrentChain } from '@/hooks/useChains'
import { isSwarmChain } from '@/services/ethswarm'
import { useStateBlock } from '@/services/ethswarm/status'

export const getSafeImplementation = async (web3: Provider, safeAddress: string, chainId: string) => {
  return web3
    .getNetwork()
    .then((network) => {
      if (network.chainId == Number(chainId)) {
        return web3.getCode(safeAddress)
      } else {
        throw {
          skip: true,
        }
      }
    })
    .then((code) => {
      if (code !== '0x') {
        return web3.getStorageAt(safeAddress, 0)
      } else {
        throw new Error(`No Safe found at address ${safeAddress} on chain with ID ${chainId}.`)
      }
    })
}

// Helper function to extract Safe address from transaction receipt
export const getSafeAddressFromTxReceipt = async (txHash: string, web3: Provider): Promise<string> => {
  const receipt = await web3.getTransactionReceipt(txHash)
  const proxyCreationEvents = receipt.logs.filter((log) => {
    return log.topics.includes(ethers.utils.id('ProxyCreation(address,address)'))
  })

  if (proxyCreationEvents.length > 0) {
    if (proxyCreationEvents[0].topics.length == 1) {
      // pre 1.4.1
      const proxyAddressData = proxyCreationEvents[0].data
      const proxyAddress = ethers.utils.getAddress(
        ethers.utils.defaultAbiCoder.decode(['address'], proxyAddressData)[0],
      )
      return proxyAddress
    } else {
      // 1.4.1 and later
      const proxyAddressTopic = proxyCreationEvents[0].topics[1]
      const proxyAddress = ethers.utils.getAddress(
        ethers.utils.defaultAbiCoder.decode(['address'], proxyAddressTopic)[0],
      )
      return proxyAddress
    }
  }

  throw new Error('Safe address not found in transaction receipt')
}

export const getSafeSDKAndImplementation = async (
  web3: Provider,
  safeAddress: string,
  chainId: string,
  multisendAddress?: string,
  multisendCallOnlyAddress?: string,
): Promise<[Safe, string]> => {
  const implementation = await getSafeImplementation(web3, safeAddress, chainId)
  if (!implementation || implementation === ethers.constants.HashZero) {
    throw new Error(`Nothing set on storage slot 0 in ${safeAddress}.`)
  }

  let implementationAddress = bytes32ToAddress(implementation)
  let sdk = await initSafeSDK({
    provider: web3,
    chainId,
    address: safeAddress,
    implementation: implementationAddress,
    multisendAddress,
    multisendCallOnlyAddress,
  })

  return [sdk, implementationAddress]
}

export const useInitSafeCoreSDK = () => {
  const dispatch = useAppDispatch()
  const web3ReadOnly = useMultiWeb3ReadOnly()
  const address = useSafeAddress()
  const chainId = useChainId()
  const currentChain = useCurrentChain()
  const multisendAddress = currentChain?.multisendAddress
  const multisendCallOnlyAddress = currentChain?.multisendCallOnlyAddress

  const stateBlock = useStateBlock()
  /** Bumped when the open Safe has got another implementation */
  const [upgrades, setUpgrades] = useState(0)

  // On mainnet, at every newer block. The provider has read it for that already
  useEffect(() => {
    const known = getStoredImplementation()
    if (!stateBlock || !web3ReadOnly || !address || !known) return
    let isCurrent = true
    getSafeImplementation(web3ReadOnly, address, chainId)
      .then((slot) => {
        const implementation = bytes32ToAddress(slot)
        if (isCurrent && getStoredImplementation() === known && implementation !== known) {
          setUpgrades((count) => count + 1)
        }
      })
      .catch(() => {})
    return () => {
      isCurrent = false
    }
  }, [stateBlock, web3ReadOnly, address, chainId])

  useEffect(() => {
    if (!web3ReadOnly || !address || !chainId) {
      // If we don't reset the SDK, a previous Safe could remain in the store
      setSafeImplementation(undefined)
      setSafeSDK(undefined)
      return
    }

    // What an earlier provider or Safe still answers must not end up in the store after this one's
    let isCurrent = true

    getSafeImplementation(web3ReadOnly, address, chainId)
      .then((impl) => {
        if (!impl || impl === ethers.constants.HashZero) {
          throw new Error(`Nothing set on storage slot 0 in ${address}.`)
        }

        let implementation = bytes32ToAddress(impl)
        if (isCurrent) setSafeImplementation(implementation)

        // A read-only instance of the SDK is sufficient because we connect the signer to it when needed
        return initSafeSDK({
          provider: web3ReadOnly,
          chainId,
          address,
          implementation,
          multisendAddress,
          multisendCallOnlyAddress,
        })
      })
      .then((sdk) => {
        if (isCurrent) setSafeSDK(sdk)
      })
      .catch((_e) => {
        if (_e.skip || !isCurrent) return

        setSafeImplementation(undefined)
        setSafeSDK(undefined)

        const e = asError(_e)
        dispatch(
          showNotification({
            message: isSwarmChain(chainId)
              ? 'Please try connecting your Safe again. Ensure the address and network are correct, and that the Swarm node holds the state of Ethereum mainnet.'
              : 'Please try connecting your Safe again. Ensure the address, chain and RPC URL are correct. If you see this error often, please consider using a more stable RPC URL.',
            groupKey: 'core-sdk-init-error',
            variant: 'error',
            detailedMessage: e.message,
          }),
        )
        trackError(ErrorCodes._105, e.message)
      })

    return () => {
      isCurrent = false
    }
  }, [dispatch, address, chainId, web3ReadOnly, multisendAddress, multisendCallOnlyAddress, upgrades])
}
