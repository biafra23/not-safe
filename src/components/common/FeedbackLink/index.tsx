import { type ReactElement, type ReactNode, type SyntheticEvent, useState } from 'react'
import { useRouter } from 'next/router'
import { Button, DialogActions, DialogContent, Link, type LinkProps, Typography } from '@mui/material'
import ModalDialog from '../ModalDialog'
import ExternalLink from '../ExternalLink'
import useChainId from '@/hooks/useChainId'
import useWallet from '@/hooks/wallets/useWallet'
import { REPO_SECURITY_URL } from '@/config/constants'
import { isSwarmChain } from '@/services/ethswarm'
import { formatBlock, formatBlockTime } from '@/services/ethswarm/format'
import { useFreedomSource, useSwarmStatus } from '@/services/ethswarm/status'
import {
  type FeedbackDetails,
  getBrowser,
  getDataSource,
  getFeedbackUrl,
  getPageName,
  getSystem,
  getVersion,
  getWalletType,
} from '@/services/feedback'
import { cleanErrorText } from '@/services/feedback/cleanErrorText'
import { getLastError } from '@/services/feedback/lastError'
import css from './styles.module.css'

const LABELS: Record<keyof FeedbackDetails, string> = {
  component: 'App or website',
  page: 'Page',
  version: 'Version',
  browser: 'Browser',
  os: 'Operating system',
  wallet: 'Wallet',
  source: 'Data source',
  block: 'Block',
  error: 'Last error',
}

const FeedbackDialog = ({ error, onClose }: { error?: string; onClose: () => void }): ReactElement => {
  const { pathname } = useRouter()
  const chainId = useChainId()
  const wallet = useWallet()
  const freedom = useFreedomSource()
  const status = useSwarmStatus()
  const swarm = isSwarmChain(chainId) ? status : undefined
  const ready = swarm?.state === 'ready' ? swarm : undefined
  const swarmError = swarm?.state === 'error' ? swarm.message : Object.values(ready?.failures ?? {}).at(-1)?.message

  const details: FeedbackDetails = {
    component: 'app',
    page: getPageName(pathname),
    version: getVersion(),
    browser: getBrowser(navigator.userAgent),
    os: getSystem(navigator.userAgent, navigator.maxTouchPoints),
    wallet: getWalletType(wallet?.label),
    source: getDataSource(chainId, ready?.node, !!freedom),
    block: ready ? `${formatBlock(ready.base.block)} ${formatBlockTime(ready.base.timestamp)}` : '',
    error: error || swarmError ? cleanErrorText(error || swarmError || '') : getLastError(),
  }

  return (
    <ModalDialog open onClose={onClose} dialogTitle="Feedback / report a bug" hideChainIndicator>
      <DialogContent>
        <Typography mt={2}>
          This opens a form on GitHub, where you describe what happened. GitHub gets these details with your click, and
          everyone can read them once you submit the form there:
        </Typography>

        <dl className={css.details}>
          {(Object.keys(LABELS) as Array<keyof FeedbackDetails>).map((id) => (
            <div key={id}>
              <dt>{LABELS[id]}</dt>
              <dd>{details[id] || 'none'}</dd>
            </div>
          ))}
        </dl>

        <Typography variant="body2">
          Addresses, amounts and links are left out of the error. Please leave them out of your text as well.
        </Typography>
        <Typography variant="body2" mt={1}>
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

/** Shows what would be filled in before anything opens. `error` is cleaned from all that can be private */
const FeedbackLink = ({
  error,
  children,
  ...props
}: { error?: string; children: ReactNode } & Pick<LinkProps, 'variant' | 'display' | 'mt'>): ReactElement => {
  const [isOpen, setIsOpen] = useState(false)

  // What the link is in can react to a click as well, such as a row that opens
  const onOpen = (event: SyntheticEvent) => {
    event.stopPropagation()
    setIsOpen(true)
  }

  return (
    <>
      <Link component="button" type="button" onClick={onOpen} {...props}>
        {children}
      </Link>
      {isOpen && <FeedbackDialog error={error} onClose={() => setIsOpen(false)} />}
    </>
  )
}

export default FeedbackLink
