import type { NextPage } from 'next'
import Head from 'next/head'
import FindSafes from '@/components/new-safe/find'
import { APP_NAME } from '@/config/constants'

const Find: NextPage = () => (
  <main>
    <Head>
      <title>{`${APP_NAME} – Find Safes by owner`}</title>
    </Head>

    <FindSafes />
  </main>
)

export default Find
