import type { ReactElement } from 'react'
import { Alert, Button } from '@mui/material'
import { formatEther } from 'ethers/lib/utils'
import SwarmBlock from '@/components/common/SwarmBlock'
import useNewestAccount from '@/hooks/useNewestAccount'
import { SWARM_GATEWAY } from '@/services/ethswarm'
import { formatDuration } from '@/services/ethswarm/format'
import { setFreedomOnly, useSwarmStatus } from '@/services/ethswarm/status'
import { useAppDispatch, useAppSelector } from '@/store'
import { selectSwarmNode, setSwarmNode } from '@/store/settingsSlice'

/** The Safe's ETH at a newer block than the list of assets is from, where the Swarm node has it */
const SwarmEthBalance = (): ReactElement | null => {
  const dispatch = useAppDispatch()
  const answer = useNewestAccount()
  const status = useSwarmStatus()
  const chosen = useAppSelector(selectSwarmNode)

  if (!answer) return null

  const { base, newest } = answer
  const list = <SwarmBlock block={base.block} time={base.timestamp} />

  const node = status?.state === 'ready' ? status.node.replace(/\/+$/, '') : undefined
  const chooseGateway = () => {
    // Else Freedom Browser's own node stays in use
    setFreedomOnly(false)
    dispatch(setSwarmNode(SWARM_GATEWAY))
  }
  const gatewayOffer = node !== SWARM_GATEWAY && (
    <>
      {' '}
      The public Swarm gateway may have {newest ? 'a newer one' : 'one'}. It sees which Safe you look at, and is saved
      in the settings
      {chosen && chosen.replace(/\/+$/, '') !== SWARM_GATEWAY && ` in place of ${chosen}`}.
      <br />
      {/* On the left: the hint of the token list opens over the right side */}
      <Button size="small" sx={{ ml: -1 }} onClick={chooseGateway}>
        Use the public gateway
      </Button>
    </>
  )

  if (!newest) {
    return (
      <Alert severity="info" sx={{ mt: 2 }}>
        This list is from block {list}. This Swarm node has no newer ETH balance, or it could not be read.
        {gatewayOffer}
      </Alert>
    )
  }

  const { balance, block, timestamp, isFinal, behind } = newest
  return (
    <Alert severity={behind ? 'warning' : 'info'} sx={{ mt: 2 }}>
      <b>{formatEther(balance.toString())} ETH</b> at block{' '}
      <SwarmBlock block={block} time={timestamp} note={isFinal ? undefined : 'not final yet'} />.
      {behind && (
        <>
          {' '}
          This was <b>{formatDuration(behind)} behind Ethereum</b> when it was read: nothing newer could be verified
          through this Swarm node.
        </>
      )}{' '}
      The list above is older: it is from block {list}.{behind && gatewayOffer}
    </Alert>
  )
}

export default SwarmEthBalance
