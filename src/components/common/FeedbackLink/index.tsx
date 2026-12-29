import { type ReactElement, type ReactNode, type SyntheticEvent, useEffect, useState } from 'react'
import { useRouter } from 'next/router'
import { Button, DialogActions, DialogContent, Link, type LinkProps, TextField, Typography } from '@mui/material'
import ModalDialog from '../ModalDialog'
import ExternalLink from '../ExternalLink'
import useChainId from '@/hooks/useChainId'
import useWallet from '@/hooks/wallets/useWallet'
import ExternalStore from '@/services/ExternalStore'
import { REPO_SECURITY_URL } from '@/config/constants'
import { isSwarmChain } from '@/services/ethswarm'
import { getFreedomSource, getSwarmStatus } from '@/services/ethswarm/status'
import {
  type FeedbackDetails,
  getBlock,
  getBrowser,
  getDataSource,
  getFeedbackUrl,
  getPageName,
  getSystem,
  getVersion,
  getWalletType,
} from '@/services/feedback'
import { cleanErrorText, LEFT_OUT } from '@/services/feedback/cleanErrorText'
import { getLastError } from '@/services/feedback/lastError'
import css from './styles.module.css'

const LABELS: Record<keyof Omit<FeedbackDetails, 'error'>, string> = {
  component: 'App or website',
  page: 'Page',
  version: 'Version',
  browser: 'Browser',
  os: 'Operating system',
  wallet: 'Wallet',
  source: 'Data source',
  block: 'Block',
}

/** Outside of the link: what the link is in, such as an error that is shown, can go away while the dialog is open */
type Request = Pick<FeedbackDetails, 'wallet' | 'source' | 'block' | 'error'>
const requests = new ExternalStore<Request>()

const Dialog = ({ request, onClose }: { request: Request; onClose: () => void }): ReactElement => {
  const { pathname } = useRouter()
  const [error, setError] = useState(request.error)

  const details: FeedbackDetails = {
    component: 'app',
    page: getPageName(pathname),
    version: getVersion(),
    browser: getBrowser(navigator.userAgent),
    os: getSystem(navigator.userAgent, navigator.maxTouchPoints),
    ...request,
    error,
  }

  return (
    <ModalDialog
      open
      onClose={onClose}
      dialogTitle="Feedback / report a bug"
      hideChainIndicator
      // Above the notifications, which can have the link
      sx={{ zIndex: 2001 }}
    >
      <DialogContent>
        <Typography mt={2}>
          This opens a form on GitHub, where you describe what happened. GitHub gets these details with your click, and
          everyone can read them once you submit the form there:
        </Typography>

        <dl className={css.details}>
          {(Object.keys(LABELS) as Array<keyof typeof LABELS>).map((id) => (
            <div key={id}>
              <dt>{LABELS[id]}</dt>
              <dd>{details[id] || 'none'}</dd>
            </div>
          ))}
        </dl>

        <TextField
          id="feedback-error"
          label="Last error"
          value={error}
          onChange={(event) => setError(event.target.value)}
          multiline
          maxRows={5}
          fullWidth
          inputProps={{ maxLength: 500 }}
          helperText="Addresses, amounts and links were left out of this text. Names can be in it: please leave nothing private."
        />

        <Typography variant="body2" mt={2}>
          A security problem? Please <ExternalLink href={REPO_SECURITY_URL}>report it privately</ExternalLink> instead.
        </Typography>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button
          variant="contained"
          href={getFeedbackUrl(details)}
          target="_blank"
          rel="noopener noreferrer"
          onClick={onClose}
        >
          Open the form
        </Button>
      </DialogActions>
    </ModalDialog>
  )
}

/** Once in the app: shows what would be filled in before anything opens */
export const FeedbackDialog = (): ReactElement | null => {
  const request = requests.useStore()
  // It is not for the page that takes the place of this one after a crash
  useEffect(() => () => requests.setStore(undefined), [])
  return request ? <Dialog request={request} onClose={() => requests.setStore(undefined)} /> : null
}

type LinkOptions = { error?: string; children: ReactNode } & Pick<LinkProps, 'variant' | 'display' | 'mt'>

const RequestLink = ({
  getRequest,
  children,
  ...props
}: Omit<LinkOptions, 'error'> & { getRequest: () => Request }): ReactElement => {
  const onOpen = (event: SyntheticEvent) => {
    // What the link is in can react to a click as well, such as a row that opens
    event.stopPropagation()
    requests.setStore(getRequest())
  }

  return (
    <Link component="button" type="button" onClick={onOpen} {...props}>
      {children}
    </Link>
  )
}

/** `error` is cleaned from all that can be private */
const FeedbackLink = ({ error, ...props }: LinkOptions): ReactElement => {
  const chainId = useChainId()
  const wallet = useWallet()

  const getRequest = (): Request => {
    const status = isSwarmChain(chainId) ? getSwarmStatus() : undefined
    const ready = status?.state === 'ready' ? status : undefined
    const failure = Object.values(ready?.failures ?? {}).at(-1)?.message ?? ''

    return {
      wallet: getWalletType(wallet?.label),
      source: getDataSource(chainId, ready?.node, !!getFreedomSource()),
      block: ready ? getBlock(ready.base) : '',
      // Never another one in place of that the link belongs to
      error: error === undefined ? cleanErrorText(failure) || getLastError() : cleanErrorText(error) || LEFT_OUT,
    }
  }

  return <RequestLink getRequest={getRequest} {...props} />
}

/**
 * In place of the app after a crash. It asks the app for nothing: what crashed it can be in the store, and would take this
 * page down as well
 */
export const CrashFeedbackLink = ({ error, ...props }: LinkOptions): ReactElement => (
  <RequestLink
    getRequest={() => ({
      wallet: 'unknown',
      source: 'unknown',
      block: '',
      error: error === undefined ? getLastError() : cleanErrorText(error) || LEFT_OUT,
    })}
    {...props}
  />
)

export default FeedbackLink
