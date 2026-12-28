import Head from 'next/head'
import type { NextPage } from 'next'

import CreateSafe from '@/components/new-safe/create'
import PagePlaceholder from '@/components/common/PagePlaceholder'
import useChainId from '@/hooks/useChainId'
import { isSwarmChain, READ_ONLY_MESSAGE } from '@/services/ethswarm'
import { APP_NAME } from '@/config/constants'

const Open: NextPage = () => {
  const isReadOnly = isSwarmChain(useChainId())

  return (
    <main>
      <Head>
        <title>{`${APP_NAME} – Create Safe Account`}</title>
      </Head>

      {isReadOnly ? (
        <PagePlaceholder
          img={<img src="/images/common/error.png" alt="A vault with a red icon in the bottom right corner" />}
          text={READ_ONLY_MESSAGE}
        />
      ) : (
        <CreateSafe />
      )}
    </main>
  )
}

export default Open
