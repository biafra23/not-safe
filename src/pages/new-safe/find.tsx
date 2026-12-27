import type { NextPage } from 'next'
import Head from 'next/head'
import FindSafes from '@/components/new-safe/find'

const Find: NextPage = () => (
  <main>
    <Head>
      <title>{'Eternal Safe – Find Safes by owner'}</title>
    </Head>

    <FindSafes />
  </main>
)

export default Find
