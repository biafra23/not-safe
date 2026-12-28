import DataManagement from '@/components/settings/DataManagement'
import SettingsHeader from '@/components/settings/SettingsHeader'
import type { NextPage } from 'next'
import Head from 'next/head'
import { APP_NAME } from '@/config/constants'

const Data: NextPage = () => {
  return (
    <>
      <Head>
        <title>{`${APP_NAME} – Settings – Data`}</title>
      </Head>

      <SettingsHeader />

      <main>
        <DataManagement />
      </main>
    </>
  )
}

export default Data
