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
    // Also where the gateway is in the settings already, but Freedom Browser's own node was chosen after that
    setFreedomOnly(false)
    dispatch(setSwarmNode(SWARM_GATEWAY))
  }

  const other = chosen.replace(/\/+$/, '') === SWARM_GATEWAY ? '' : chosen
  // Nothing is stored at an address that other sites share
  const effect = getBrowserStorage('localStorage')
    ? `is saved in the settings${other && ` in place of ${other}`}`
    : other
    ? `replaces ${other} in the settings, which are kept here only until you load this page again`
    : 'stays in the settings until you load this page again'
  return { choose, effect }
}

export default useSwarmGateway
