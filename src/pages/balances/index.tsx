import type { NextPage } from 'next'
import Head from 'next/head'

import AssetsTable from '@/components/balances/AssetsTable'
import SwarmEthBalance from '@/components/balances/SwarmEthBalance'
import SwarmFoundTokens from '@/components/balances/SwarmFoundTokens'
import AssetsHeader from '@/components/balances/AssetsHeader'
import useBalances from '@/hooks/useBalances'

import PagePlaceholder from '@/components/common/PagePlaceholder'
import NoAssetsIcon from '@/public/images/balances/no-assets.svg'
import TokenListSelect from '@/components/balances/TokenListSelect'
import { APP_NAME } from '@/config/constants'

const Balances: NextPage = () => {
  const { error } = useBalances()

  return (
    <>
      <Head>
        <title>{`${APP_NAME} – Assets`}</title>
      </Head>

      <AssetsHeader>
        <TokenListSelect />
      </AssetsHeader>

      <main>
        {error ? (
          <PagePlaceholder img={<NoAssetsIcon />} text="There was an error loading your assets" />
        ) : (
          <>
            <AssetsTable />
            <SwarmEthBalance />
            <SwarmFoundTokens />
          </>
        )}
      </main>
    </>
  )
}

export default Balances
