import { type ReactElement, useEffect, useState } from 'react'
import { Button, Grid, Paper, Typography } from '@mui/material'
import { getDebugLog, isDebug } from '@/services/ethswarm/debugLog'

/** Only there when the app was opened with `?debug=1` */
const DebugLog = (): ReactElement | null => {
  // Not known where the page is built, so only after it is there
  const [isShown, setIsShown] = useState(false)
  const [result, setResult] = useState('')

  useEffect(() => setIsShown(isDebug()), [])

  if (!isShown) return null

  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(getDebugLog())
      setResult('Copied.')
    } catch {
      setResult('Your browser did not let the app copy it. The same lines are in its console.')
    }
  }

  return (
    <Paper sx={{ padding: 4, mt: 2 }}>
      <Grid container spacing={3}>
        <Grid item lg={4} xs={12}>
          <Typography variant="h4" fontWeight={700}>
            Debug log
          </Typography>
        </Grid>

        <Grid item xs>
          <Typography mb={2}>
            What is read from Swarm is written to the browser&apos;s console. It is sent nowhere. The log names the
            accounts and contracts that were read, and your Swarm node: look through it before you share it. It is off
            again once you open the app with <code>?debug=0</code>.
          </Typography>
          <Button variant="contained" onClick={onCopy}>
            Copy debug log
          </Button>
          <Typography role="status" variant="body2" mt={1}>
            {result}
          </Typography>
        </Grid>
      </Grid>
    </Paper>
  )
}

export default DebugLog
