import type { ReactElement } from 'react'
import { useCallback } from 'react'
import { Box, Button } from '@mui/material'
import { useCurrentChain } from '@/hooks/useChains'
import useOnboard from '@/hooks/wallets/useOnboard'
import useIsWrongChain from '@/hooks/useIsWrongChain'
import css from './styles.module.css'
import { switchWalletChain } from '@/services/tx/tx-sender/sdk'
import { asError } from '@/services/exceptions/utils'
import { useAppDispatch } from '@/store'
import { showNotification } from '@/store/notificationsSlice'
import { isWalletRejection } from '@/utils/wallets'
import { isReadOnlyChain } from '@/services/ethswarm'

const ChainSwitcher = ({ fullWidth }: { fullWidth?: boolean }): ReactElement | null => {
  const chain = useCurrentChain()
  const onboard = useOnboard()
  const isWrongChain = useIsWrongChain()
  const dispatch = useAppDispatch()

  const handleChainSwitch = useCallback(async () => {
    if (!onboard || !chain) return

    try {
      await switchWalletChain(onboard, chain.chainId)
    } catch (error) {
      if (isWalletRejection(asError(error))) return
      dispatch(showNotification({ message: asError(error).message, groupKey: 'switch-chain-error', variant: 'error' }))
    }
  }, [chain, dispatch, onboard])

  // Nothing is signed on a read-only network, so the wallet's network does not matter there
  if (!isWrongChain || isReadOnlyChain(chain?.chainId)) return null

  return (
    <Button onClick={handleChainSwitch} variant="outlined" size="small" fullWidth={fullWidth} color="primary">
      Switch to&nbsp;
      <Box className={css.circle} bgcolor={chain?.theme?.backgroundColor || ''} />
      &nbsp;{chain?.chainName}
    </Button>
  )
}

export default ChainSwitcher
