import type { ReactElement, ReactNode } from 'react'
import { SvgIcon, Typography } from '@mui/material'
import GitHubIcon from '@mui/icons-material/GitHub'
import Link from 'next/link'
import { useRouter } from 'next/router'
import css from './styles.module.css'
import { AppRoutes } from '@/config/routes'
import packageJson from '../../../../package.json'
import ExternalLink from '../ExternalLink'
import MUILink from '@mui/material/Link'
import { APP_NAME, REPO_HELP_URL, SOURCE_URL } from '@/config/constants'
import FeedbackLink from '../FeedbackLink'
import ModifiedVersion from '../ModifiedVersion'

const footerPages = [AppRoutes.welcome.index, AppRoutes.settings.index, AppRoutes.imprint]

const FooterLink = ({ children, href }: { children: ReactNode; href: string }): ReactElement => {
  return href ? (
    <Link href={href} passHref legacyBehavior>
      <MUILink>{children}</MUILink>
    </Link>
  ) : (
    <MUILink>{children}</MUILink>
  )
}

const Footer = (): ReactElement | null => {
  const router = useRouter()

  if (!footerPages.some((path) => router.pathname.startsWith(path))) {
    return null
  }

  const getHref = (path: string): string => {
    return router.pathname === path ? '' : path
  }

  return (
    <footer className={css.container}>
      <ul>
        <li>
          <Typography variant="caption">{APP_NAME}</Typography>
        </li>
        <li>
          <FooterLink href={getHref(AppRoutes.imprint)}>Imprint</FooterLink>
        </li>
        <li>
          <FooterLink href={getHref(AppRoutes.settings.index)}>Preferences</FooterLink>
        </li>
        <li>
          <ExternalLink href={REPO_HELP_URL} noIcon sx={{ span: { textDecoration: 'underline' } }}>
            Help
          </ExternalLink>
        </li>

        <li>
          <FeedbackLink variant="caption">Feedback / report a bug</FeedbackLink>
        </li>

        <li>
          <ExternalLink href={SOURCE_URL} noIcon>
            <SvgIcon component={GitHubIcon} inheritViewBox fontSize="inherit" sx={{ mr: 0.5 }} /> v{packageJson.version}
          </ExternalLink>
        </li>
      </ul>
      <ModifiedVersion variant="caption" />
    </footer>
  )
}

export default Footer
