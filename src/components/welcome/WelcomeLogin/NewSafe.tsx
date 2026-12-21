import { Button } from '@mui/material'
import Link from 'next/link'
import { AppRoutes } from '@/config/routes'

const NewSafe = () => {
  return (
    <Button
      component={Link}
      href={AppRoutes.newSafe.create}
      sx={{ minHeight: '42px' }}
      variant="contained"
      size="small"
      disableElevation
      fullWidth
    >
      Create Safe
    </Button>
  )
}

export default NewSafe
