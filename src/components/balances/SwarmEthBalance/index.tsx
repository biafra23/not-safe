import type { ReactElement } from 'react'
import { Alert, Button } from '@mui/material'
import { formatEther } from 'ethers/lib/utils'
import useNewestAccount from '@/hooks/useNewestAccount'
import { SWARM_GATEWAY } from '@/services/ethswarm'
import { formatBlock, formatTime } from '@/services/ethswarm/format'
import { useAppDispatch } from '@/store'
import { setSwarmNode } from '@/store/settingsSlice'

/** The Safe's ETH at a newer block than the list of assets is from, where the Swarm node has it */
const SwarmEthBalance = (): ReactElement | null => {
  const dispatch = useAppDispatch()
  const answer = useNewestAccount()

  if (!answer) return null

  const { base, newest } = answer
  const list = `block ${formatBlock(base.block)} (${formatTime(base.timestamp)})`

  if (!newest) {
    return (
      <Alert severity="info" sx={{ mt: 2 }}>
        This list is from {list}. This Swarm node has no newer ETH balance, or it could not be read.
        <br />
        {/* On the left: the hint of the token list opens over the right side */}
        <Button size="small" sx={{ ml: -1 }} onClick={() => dispatch(setSwarmNode(SWARM_GATEWAY))}>
          Read from mainnet Swarm
        </Button>
      </Alert>
    )
  }

  const { balance, block, timestamp, isFinal } = newest
  return (
    <Alert severity="info" sx={{ mt: 2 }}>
      <b>{formatEther(balance.toString())} ETH</b> at block {formatBlock(block)} ({formatTime(timestamp)}
      {!isFinal && ', not final yet'}). The list above is older: it is from {list}.
    </Alert>
  )
}

export default SwarmEthBalance
