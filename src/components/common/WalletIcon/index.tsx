import { Skeleton } from '@mui/material'
import { getWalletIconUrl } from '@/hooks/wallets/announced'

const WalletIcon = ({
  provider,
  width = 30,
  height = 30,
  icon,
}: {
  provider: string
  width?: number
  height?: number
  icon?: string
}) => {
  return icon ? (
    <img width={width} height={height} src={getWalletIconUrl(icon)} alt={`${provider} logo`} />
  ) : (
    <Skeleton variant="circular" width={width} height={height} />
  )
}

export default WalletIcon
