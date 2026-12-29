import { Typography, Link } from '@mui/material'
import type { FallbackRender } from '@sentry/react'

import { IS_PRODUCTION, REPO_HELP_URL } from '@/config/constants'
import { addBasePath } from 'next/dist/client/add-base-path'
import { AppRoutes } from '@/config/routes'
import WarningIcon from '@/public/images/notifications/warning.svg'

import css from '@/components/common/ErrorBoundary/styles.module.css'
import CircularIcon from '../icons/CircularIcon'
import { CrashFeedbackLink, FeedbackDialog } from '../FeedbackLink'
import ExternalLink from '../ExternalLink'

const ErrorBoundary: FallbackRender = ({ error, componentStack }) => {
  return (
    <div className={css.container}>
      <div className={css.wrapper}>
        <Typography variant="h3" color="text.primary">
          Something went wrong,
          <br />
          please try again.
        </Typography>

        <CircularIcon icon={WarningIcon} badgeColor="warning" />

        {IS_PRODUCTION ? (
          <Typography color="text.primary">
            In case the problem persists, please check our <ExternalLink href={REPO_HELP_URL}>Help Center</ExternalLink>
            .
          </Typography>
        ) : (
          <>
            {/* Error may be undefined despite what the type says */}
            <Typography color="error">{error?.toString()}</Typography>
            <Typography color="error">{componentStack}</Typography>
          </>
        )}
        <CrashFeedbackLink error={error?.toString()} mt={2}>
          Report this problem
        </CrashFeedbackLink>
        {/* The one of the app is gone with the rest of it */}
        <FeedbackDialog />
        <Link href={addBasePath(AppRoutes.welcome.index)} color="primary" mt={2}>
          Go home
        </Link>
      </div>
    </div>
  )
}

export default ErrorBoundary
