import { type ReactElement, useEffect, useState } from 'react'
import { useMultiWeb3ReadOnly } from '@/hooks/wallets/web3'
import { formatBlock, formatBlockTime } from '@/services/ethswarm/format'
import { SwarmProvider } from '@/services/ethswarm/provider'

/** Undefined while it is read, null when it could not be */
const useBlockTime = (block: number, known?: number): number | null | undefined => {
  const provider: unknown = useMultiWeb3ReadOnly()
  const [read, setRead] = useState<{ block: number; time: number | null }>()

  useEffect(() => {
    if (known !== undefined || !(provider instanceof SwarmProvider)) return
    let isCurrent = true
    provider
      .blockTime(block)
      .catch(() => null)
      .then((time) => {
        if (isCurrent) setRead({ block, time })
      })
    return () => {
      isCurrent = false
    }
  }, [provider, block, known])

  return known ?? (read?.block === block ? read.time : undefined)
}

/** The number of a block with its date and time. `time` is the block's own where the caller has it, else its header is read */
export const useBlockText = (block: number, time?: number, note?: string): string => {
  const blockTime = useBlockTime(block, time)
  const details = blockTime !== undefined ? formatBlockTime(blockTime, note) : note && `(${note})`
  return [formatBlock(block), details].filter(Boolean).join(' ')
}

/** Every block number the app shows goes through here, or, in the text of an error, through `addBlockTimes` */
const SwarmBlock = ({ block, time, note }: { block: number; time?: number; note?: string }): ReactElement => (
  <>{useBlockText(block, time, note)}</>
)

export default SwarmBlock
