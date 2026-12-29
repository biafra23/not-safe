import type { NextPage } from 'next'
import Head from 'next/head'
import NewSafeSocial from '@/components/welcome/NewSafeSocial'
import { APP_NAME } from '@/config/constants'

const SocialLogin: NextPage = () => {
  return (
    <>
      <Head>
        <title>{`${APP_NAME} – Welcome`}</title>
      </Head>

      <NewSafeSocial />
    </>
  )
}

export default SocialLogin
