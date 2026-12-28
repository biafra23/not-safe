import type { ReactElement } from 'react'
import { addBasePath } from 'next/dist/client/add-base-path'
import { Link, Typography, type TypographyProps } from '@mui/material'
import { RELEASE_DATE, SOURCE_URL, UPSTREAM_URL } from '@/config/constants'

const external = { target: '_blank', rel: 'noreferrer' }

/** The notices that the GPL asks for: that this is a modified version and since when, its license and its source */
const ModifiedVersion = (props: Pick<TypographyProps, 'variant'>): ReactElement => (
  <Typography {...props} component="p" data-testid="modified-version">
    This is a modified version of{' '}
    <Link href={UPSTREAM_URL} {...external}>
      Eternal Safe
    </Link>
    {RELEASE_DATE && `, dated ${RELEASE_DATE}`}, and not affiliated with Safe or Eternal Safe. It is free software under
    the{' '}
    <Link href={addBasePath('/LICENSE.txt')} {...external}>
      GPL-3.0
    </Link>
    , without any warranty.{' '}
    <Link href={SOURCE_URL} {...external}>
      Source code
    </Link>
    .
  </Typography>
)

export default ModifiedVersion
