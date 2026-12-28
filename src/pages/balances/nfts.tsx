import type { NextPage } from 'next'
import Head from 'next/head'
import { Grid } from '@mui/material'
import AssetsHeader from '@/components/balances/AssetsHeader'
import SwarmFoundTokens from '@/components/balances/SwarmFoundTokens'
import NftCollections from '@/components/nfts/NftCollections'
import { APP_NAME } from '@/config/constants'

const NFTs: NextPage = () => {
  return (
    <>
      <Head>
        <title>{`${APP_NAME} – NFTs`}</title>
      </Head>

      <AssetsHeader />

      <main>
        <Grid container spacing={3}>
          <Grid item xs>
            <NftCollections />
            <SwarmFoundTokens variant="nft" />
          </Grid>
        </Grid>
      </main>
    </>
  )
}

export default NFTs
