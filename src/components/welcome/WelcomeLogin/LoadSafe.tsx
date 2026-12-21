import { Button } from '@mui/material'
import Link from 'next/link'
import { AppRoutes } from '@/config/routes'

const LoadSafe = () => {
  return (
    <Button
      component={Link}
      href={AppRoutes.newSafe.load}
      sx={{ minHeight: '42px' }}
      variant="contained"
      size="small"
      disableElevation
      fullWidth
    >
      Load Safe
    </Button>
  )
}

export default LoadSafe
