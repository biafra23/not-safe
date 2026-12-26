import { SWARM_GATEWAY } from '@/services/ethswarm'
import { setFreedomOnly } from '@/services/ethswarm/status'
import { getBrowserStorage } from '@/services/local-storage/sharedOrigin'
import { useAppDispatch, useAppSelector } from '@/store'
import { selectSwarmNode, setSwarmNode } from '@/store/settingsSlice'

/** To read from the public gateway from now on: `choose`, and what it does to the settings, as the end of a sentence */
const useSwarmGateway = (): { choose: () => void; effect: string } => {
  const dispatch = useAppDispatch()
  const chosen = useAppSelector(selectSwarmNode)

  const choose = () => {
    // Else Freedom Browser's own node stays in use
    setFreedomOnly(false)
    dispatch(setSwarmNode(SWARM_GATEWAY))
  }

  const isReplacing = chosen && chosen.replace(/\/+$/, '') !== SWARM_GATEWAY
  // Nothing is stored at an address that other sites share
  const kept = getBrowserStorage('localStorage')
    ? 'is saved in the settings'
    : 'stays in the settings only until you load this page again'
  return { choose, effect: isReplacing ? `${kept} in place of ${chosen}` : kept }
}

export default useSwarmGateway
