import type { NextPage } from 'next'
import Head from 'next/head'
import SettingsHeader from '@/components/settings/SettingsHeader'
import EnvironmentVariables from '@/components/settings/EnvironmentVariables'
import DebugLog from '@/components/settings/DebugLog'
import { APP_NAME } from '@/config/constants'

const EnvironmentVariablesPage: NextPage = () => {
  return (
    <>
      <Head>
        <title>{`${APP_NAME} – Settings – Environment variables`}</title>
      </Head>

      <SettingsHeader />

      <main>
        <EnvironmentVariables />
        <DebugLog />
      </main>
    </>
  )
}

export default EnvironmentVariablesPage
