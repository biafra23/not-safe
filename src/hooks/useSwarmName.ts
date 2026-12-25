import { isAddress } from 'ethers/lib/utils'
import useAsync from '@/hooks/useAsync'
import useSwarmProvider from '@/hooks/useSwarmProvider'
import { formatDay } from '@/services/ethswarm/format'
import { lookupAddress } from '@/services/ens'

/** On mainnet, the primary ENS name of an address, with a note of the day it is from. Undefined for no address */
const useSwarmName = (address: string | undefined): { name: string; note: string } | undefined => {
  const provider = useSwarmProvider()

  // No promise where there is nothing to look up: it would render every address on the page twice more
  const [found] = useAsync(() => {
    if (!provider || !address || !isAddress(address)) return
    return lookupAddress(provider, address).then((name) => ({ address, name }))
  }, [provider, address])

  // Not that of the address shown before
  if (!provider || !found?.name || found.address !== address) return
  const { snapshot, timestamp } = provider.base
  return { name: found.name, note: `ENS, ${formatDay((snapshot ?? { timestamp }).timestamp)}` }
}

export default useSwarmName
