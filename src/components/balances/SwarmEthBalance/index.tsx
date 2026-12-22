import type { ReactElement } from 'react'
import { Alert, Button } from '@mui/material'
import { formatEther } from 'ethers/lib/utils'
import useAsync from '@/hooks/useAsync'
import useSafeAddress from '@/hooks/useSafeAddress'
import { useWeb3ReadOnly } from '@/hooks/wallets/web3'
import { SWARM_GATEWAY } from '@/services/ethswarm'
import { formatBlock, formatTime } from '@/services/ethswarm/format'
import { SwarmProvider } from '@/services/ethswarm/provider'
import { useAppDispatch } from '@/store'
import { setSwarmNode } from '@/store/settingsSlice'

/** The Safe's ETH at a newer block than the list of assets is from, where the Swarm node has it */
const SwarmEthBalance = (): ReactElement | null => {
  const dispatch = useAppDispatch()
  const safeAddress = useSafeAddress()
  const web3: unknown = useWeb3ReadOnly()
  const provider = web3 instanceof SwarmProvider ? web3 : undefined

  const [answer, error] = useAsync(async () => {
    if (!provider || !safeAddress) return
    return { newest: await provider.newestBalance(safeAddress) }
  }, [provider, safeAddress])

  if (!provider || (!answer && !error)) return null

  const list = `block ${formatBlock(provider.base.block)} (${formatTime(provider.base.timestamp)})`

  if (!answer?.newest) {
    return (
      <Alert
        severity="info"
        sx={{ mb: 2 }}
        action={
          <Button size="small" color="inherit" onClick={() => dispatch(setSwarmNode(SWARM_GATEWAY))}>
            Read from mainnet Swarm
          </Button>
        }
      >
        This list is from {list}. A newer ETH balance could not be read from this Swarm node.
      </Alert>
    )
  }

  const { balance, block, timestamp, isFinal } = answer.newest
  return (
    <Alert severity="info" sx={{ mb: 2 }}>
      <b>{formatEther(balance.toString())} ETH</b> at block {formatBlock(block)} ({formatTime(timestamp)}
      {!isFinal && ', not final yet'}). The list below is older: it is from {list}.
    </Alert>
  )
}

export default SwarmEthBalance
