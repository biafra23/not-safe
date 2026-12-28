import type { NextPage } from 'next'
import Head from 'next/head'
import useTxHistory from '@/hooks/useTxHistory'
import PaginatedTxns from '@/components/common/PaginatedTxns'
import TxHeader from '@/components/transactions/TxHeader'
import { Box } from '@mui/material'
import { APP_NAME } from '@/config/constants'

const History: NextPage = () => {
  return (
    <>
      <Head>
        <title>{`${APP_NAME} – Transaction history`}</title>
      </Head>

      <TxHeader />

      <main>
        <Box mb={4}>
          <PaginatedTxns useTxns={useTxHistory} />
        </Box>
      </main>
    </>
  )
}

export default History
