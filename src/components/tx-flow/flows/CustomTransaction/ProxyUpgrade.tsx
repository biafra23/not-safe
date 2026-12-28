import { memo, type ReactElement } from 'react'
import { Alert, Box, Button, Typography } from '@mui/material'
import ErrorMessage from '@/components/tx/ErrorMessage'
import useAsync from '@/hooks/useAsync'
import useSafeAddress from '@/hooks/useSafeAddress'
import { useMultiWeb3ReadOnly } from '@/hooks/wallets/web3'
import { getUpgradeCall, readProxy, type UpgradeCall } from '@/utils/proxy'

/** Says of a proxy what it runs now and who may change that, and fills in the call that does */
const ProxyUpgrade = ({
  address,
  onUpgrade,
}: {
  address: string
  onUpgrade: (call: UpgradeCall) => void
}): ReactElement | null => {
  const provider = useMultiWeb3ReadOnly()
  const safeAddress = useSafeAddress()
  const [proxy, error, isLoading] = useAsync(
    () => (provider ? readProxy(provider, address) : undefined),
    [provider, address],
  )

  if (isLoading) {
    return (
      <Typography variant="body2" color="text.secondary" mt={1}>
        Checking whether this contract is a proxy…
      </Typography>
    )
  }
  if (error || !provider) {
    return (
      <Box mt={2}>
        <ErrorMessage level="warning" error={error}>
          Not checked whether this contract is a proxy that can be upgraded
          {error ? '.' : ': there is no connection to the network yet.'}
        </ErrorMessage>
      </Box>
    )
  }
  if (!proxy) return null

  const { implementation, admin, adminOwner } = proxy
  const call = getUpgradeCall(address, safeAddress, proxy)

  return (
    <Alert
      severity={call.isAllowed === false ? 'warning' : 'info'}
      data-testid="proxy-upgrade"
      sx={{ mt: 2 }}
      action={
        <Button size="small" color="inherit" onClick={() => onUpgrade(call)}>
          Upgrade
        </Button>
      }
    >
      <Typography variant="body2" sx={{ wordBreak: 'break-word' }}>
        This contract is a proxy. It runs the code of {implementation}.{' '}
        {!admin && 'That code decides who may upgrade it.'}
        {admin && !adminOwner && `${admin} may upgrade it.`}
        {admin && adminOwner && `Its ProxyAdmin ${admin} may upgrade it, for ${adminOwner}.`}
        {call.isAllowed && ' That is this Safe.'}
        {call.isAllowed === false && ' That is not this Safe, so an upgrade from here would fail.'}
      </Typography>
    </Alert>
  )
}

export default memo(ProxyUpgrade)
