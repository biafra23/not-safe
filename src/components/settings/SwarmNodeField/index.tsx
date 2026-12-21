import type { ReactElement } from 'react'
import { SvgIcon, TextField, Tooltip, Typography } from '@mui/material'
import type { UseFormRegisterReturn } from 'react-hook-form'
import InfoIcon from '@/public/images/notifications/info.svg'
import { checkNodeUrl } from '@/services/ethswarm/client'
import { asError } from '@/services/exceptions/utils'

export const validateSwarmNode = async (value: string): Promise<string | undefined> => {
  if (!value.trim()) return
  try {
    await checkNodeUrl(value)
  } catch (e) {
    return asError(e).message
  }
}

/** Takes the place of the RPC URL on mainnet: which Swarm node it is read from. */
const SwarmNodeField = ({ field, error }: { field: UseFormRegisterReturn; error?: string }): ReactElement => {
  return (
    <>
      <Typography fontWeight={700} mb={2} mt={3}>
        Swarm node
        <Tooltip
          placement="top"
          arrow
          title="The API of a Bee node, for example http://localhost:1633. It has to hold the whole state of Ethereum mainnet. What it returns is verified in your browser."
        >
          <span>
            <SvgIcon
              component={InfoIcon}
              inheritViewBox
              fontSize="small"
              color="border"
              sx={{ verticalAlign: 'middle', ml: 0.5 }}
            />
          </span>
        </Tooltip>
      </Typography>

      <TextField
        {...field}
        variant="outlined"
        type="url"
        placeholder="Chosen automatically"
        error={!!error}
        helperText={
          error ||
          'Leave empty to use the node that serves this page, the one of Freedom Browser or the public Swarm gateway, whichever has the state.'
        }
        inputProps={{ 'aria-label': 'Swarm node' }}
        fullWidth
      />
    </>
  )
}

export default SwarmNodeField
