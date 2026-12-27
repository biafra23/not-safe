import { useEffect } from 'react'
import { ImplementationVersionState, type SafeInfo } from '@safe-global/safe-gateway-typescript-sdk'
import useAsync, { type AsyncResult } from '../useAsync'
import useSafeAddress from '../useSafeAddress'
import { useChainId } from '../useChainId'
import useIntervalCounter from '../useIntervalCounter'
import useSafeInfo from '../useSafeInfo'
import { Errors, logError } from '@/services/exceptions'
import { POLLING_INTERVAL } from '@/config/constants'
import { useSafeImplementation, useSafeSDK } from '@/hooks/coreSDK/safeCoreSDK'
import { getMultiWeb3ReadOnly } from '@/hooks/wallets/web3'
import { SwarmProvider } from '@/services/ethswarm/provider'
import { useStateBlock } from '@/services/ethswarm/status'
import { addressEx } from '@/utils/addresses'
import type Safe from '@safe-global/protocol-kit'
import type { EthersAdapter } from '@safe-global/protocol-kit'
import { Contract } from 'ethers'
import { _SAFE_DEPLOYMENTS, _SAFE_L2_DEPLOYMENTS } from '@safe-global/safe-deployments/dist/deployments'
import semverSatisfies from 'semver/functions/satisfies'

const isKnownContract = (address: string): boolean => {
  return _SAFE_DEPLOYMENTS
    .concat(_SAFE_L2_DEPLOYMENTS)
    .some((safeDeployments) =>
      (Object.values(safeDeployments.deployments) ?? []).some((deployment) => deployment.address === address),
    )
}

/** The SDK gives no more than this many modules of a Safe from version 1.3.0 on, and does not say so */
const MODULES_PAGE = 10

/** More than any Safe has: a contract that only looks like one could go on for ever */
const MAX_MODULES = 500

const MODULES_ABI = [
  'function getModulesPaginated(address start, uint256 pageSize) view returns (address[] array, address next)',
]

/** All of them: a module can move a Safe's funds without its owners, so none may go unsaid */
export const getAllModules = async (sdk: Safe): Promise<string[]> => {
  // A copy: ethers freezes what it decodes
  const modules = [...(await sdk.getModules())]
  if (modules.length !== MODULES_PAGE) return modules

  // Older versions give all at once, which can be as many by chance, and have no pages
  if (semverSatisfies(await sdk.getContractVersion(), '<1.1.1')) return modules

  const provider = (sdk.getEthAdapter() as EthersAdapter).getProvider()
  const contract = new Contract(await sdk.getAddress(), MODULES_ABI, provider)
  for (let hasMore = true; hasMore; ) {
    // From the last one on: the `next` of version 1.3.0 is a module that the next page would leave out
    const { array }: { array: string[] } = await contract.getModulesPaginated(modules[modules.length - 1], MODULES_PAGE)
    // No Safe repeats one. A cut list would hide what is missing, so it is none at all
    if (array.some((module) => modules.includes(module)) || modules.length + array.length > MAX_MODULES) {
      throw new Error('This contract does not list its modules as a Safe does')
    }
    modules.push(...array)
    hasMore = array.length === MODULES_PAGE
  }
  return modules
}

export const getSafeInfo = async (sdk: Safe, implementation: string): Promise<SafeInfo> => {
  const [address, chainId, nonce, threshold, owners, modules, guard, fallbackHandler, contractVersion] =
    await Promise.all([
      sdk.getAddress(),
      sdk.getChainId(),
      sdk.getNonce(),
      sdk.getThreshold(),
      sdk.getOwners(),
      getAllModules(sdk),
      sdk.getGuard().catch(console.error),
      sdk.getFallbackHandler(),
      sdk.getContractVersion(),
    ])

  let version = contractVersion.toString()
  if (!sdk.getContractManager().isL1SafeMasterCopy) {
    version = version + '+L2'
  }

  let implementationVersionState = isKnownContract(implementation)
    ? semverSatisfies(version, '<1.4.1')
      ? ImplementationVersionState.OUTDATED
      : ImplementationVersionState.UP_TO_DATE
    : ImplementationVersionState.UNKNOWN

  let info: SafeInfo = {
    address: { value: address },
    chainId: chainId.toString(),
    nonce,
    threshold,
    owners: owners.map(addressEx),
    implementation: addressEx(implementation),
    implementationVersionState,

    modules: modules.map(addressEx),
    guard: guard ? addressEx(guard) : null,
    fallbackHandler: addressEx(fallbackHandler),
    version,

    // these tags are used to force hook reloads, not needed in Eternal Safe
    collectiblesTag: '',
    txQueuedTag: '',
    txHistoryTag: '',
    messagesTag: '',
  }

  return info
}

export const useLoadSafeInfo = (): AsyncResult<SafeInfo> => {
  const address = useSafeAddress()
  const chainId = useChainId()
  const [pollCount, resetPolling] = useIntervalCounter(POLLING_INTERVAL)
  const sdk = useSafeSDK()
  const implementation = useSafeImplementation()
  const { safe } = useSafeInfo()
  const stateBlock = useStateBlock()
  const isStoredSafeValid = safe.chainId === chainId && safe.address.value === address

  const [data, error, loading] = useAsync<SafeInfo | undefined>(async () => {
    if (!sdk || !implementation) return

    const provider: unknown = getMultiWeb3ReadOnly()
    for (;;) {
      const block = provider instanceof SwarmProvider ? provider.base.blockHash : undefined
      const info = await getSafeInfo(sdk, implementation)
      // Else some of it can be of the block before and some of the new one
      if (!(provider instanceof SwarmProvider) || provider.base.blockHash === block) return info
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pollCount, sdk, implementation, stateBlock])

  // Reset the counter when safe SDK (based on address/chainId) changes
  useEffect(() => {
    resetPolling()
  }, [resetPolling, sdk])

  // Log errors
  useEffect(() => {
    if (error) {
      logError(Errors._600, error.message)
    }
  }, [error])

  return [
    // Return stored SafeInfo between polls
    data ?? (isStoredSafeValid ? safe : data),
    error,
    loading,
  ]
}

export default useLoadSafeInfo
