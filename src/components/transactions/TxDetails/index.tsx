import React, { type ReactElement } from 'react'
import type { TransactionSummary } from '@safe-global/safe-gateway-typescript-sdk'
import { Operation } from '@safe-global/safe-gateway-typescript-sdk'
import { Box, Typography } from '@mui/material'

import TxSigners from '@/components/transactions/TxSigners'
import Summary from '@/components/transactions/TxDetails/Summary'
import TxData from '@/components/transactions/TxDetails/TxData'
import TransferTxInfo from '@/components/transactions/TxDetails/TxData/Transfer'
import {
  isAwaitingExecution,
  isModuleExecutionInfo,
  isMultiSendTxInfo,
  isMultisigDetailedExecutionInfo,
  isMultisigExecutionInfo,
  isTrustedTransfer,
  isTxQueued,
  type TransactionDetails,
} from '@/utils/transaction-guards'
import { InfoDetails } from '@/components/transactions/InfoDetails'
import EthHashInfo from '@/components/common/EthHashInfo'
import css from './styles.module.css'
import TxShareLink from '../TxShareLink'
import { ErrorBoundary } from '@sentry/react'
import ExecuteTxButton from '@/components/transactions/ExecuteTxButton'
import SignTxButton from '@/components/transactions/SignTxButton'
import RejectTxButton from '@/components/transactions/RejectTxButton'
import { DelegateCallWarning, UnsignedWarning } from '@/components/transactions/Warning'
import Multisend from '@/components/transactions/TxDetails/TxData/DecodedData/Multisend'
import useIsPending from '@/hooks/useIsPending'
import { isTrustedTx } from '@/utils/transactions'
import { useSafeTransactionFromDetails } from '@/hooks/useConvertTx'

export const NOT_AVAILABLE = 'n/a'

type TxDetailsProps = {
  txSummary: TransactionSummary
  txDetails: TransactionDetails
}

const TxDetailsBlock = ({ txSummary, txDetails }: TxDetailsProps): ReactElement => {
  const isPending = useIsPending(txSummary.id)
  const isQueue = isTxQueued(txSummary.txStatus)
  const awaitingExecution = isAwaitingExecution(txSummary.txStatus)
  // Also what was not executed by the owners: a received transfer, or a module's transaction
  const isUnsigned =
    !isMultisigExecutionInfo(txSummary.executionInfo) || txSummary.executionInfo.confirmationsSubmitted === 0

  const isUntrusted =
    isMultisigDetailedExecutionInfo(txDetails.detailedExecutionInfo) &&
    txDetails.detailedExecutionInfo.trusted === false

  const isTrusted = isTrustedTx(txSummary)

  const safeTx = useSafeTransactionFromDetails(txDetails)

  return (
    <>
      {/* /Details */}
      <div className={`${css.details} ${isUnsigned ? css.noSigners : ''}`}>
        {/* The link asks the owners for the transaction, and what a module did is none of theirs */}
        {safeTx && txDetails.txData && !isModuleExecutionInfo(txSummary.executionInfo) && (
          <div className={css.shareLink}>
            <TxShareLink safeTx={safeTx} />
          </div>
        )}

        <div className={css.txData}>
          <ErrorBoundary fallback={<div>Error parsing data</div>}>
            {txDetails.note ? (
              <Typography>{txDetails.note}</Typography>
            ) : (
              <TxData txDetails={txDetails} trusted={isTrusted} />
            )}
          </ErrorBoundary>
        </div>

        {!!txDetails.transfers?.length && (
          <div className={css.txData}>
            <Typography fontWeight={700} mb={1}>
              Tokens moved
            </Typography>
            <Box display="flex" flexDirection="column" gap={2}>
              {txDetails.transfers.map((transfer, i) => (
                <TransferTxInfo
                  key={i}
                  txInfo={transfer}
                  txStatus={txDetails.txStatus}
                  trusted={isTrustedTransfer(transfer)}
                />
              ))}
            </Box>
          </div>
        )}

        {/* Module information*/}
        {isModuleExecutionInfo(txSummary.executionInfo) && (
          <div className={css.txModule}>
            <InfoDetails title="Module:">
              <EthHashInfo
                address={txSummary.executionInfo.address.value}
                shortAddress={false}
                showCopyButton
                hasExplorer
              />
            </InfoDetails>
          </div>
        )}

        <div className={css.txSummary}>
          {isUntrusted && !isPending && <UnsignedWarning />}

          {txDetails.txData?.operation === Operation.DELEGATE && (
            <div className={css.delegateCall}>
              <DelegateCallWarning showWarning={!txDetails.txData.trustedDelegateCallTarget} />
            </div>
          )}
          <Summary txDetails={txDetails} />
        </div>

        {isMultiSendTxInfo(txDetails.txInfo) && (
          <div className={`${css.multiSend}`}>
            <ErrorBoundary fallback={<div>Error parsing data</div>}>
              <Multisend txData={txDetails.txData} />
            </ErrorBoundary>
          </div>
        )}
      </div>

      {/* Signers */}
      {!isUnsigned && (
        <div className={css.txSigners}>
          <TxSigners txDetails={txDetails} txSummary={txSummary} />
          {txDetails.signersNote && (
            <Typography variant="body2" color="text.secondary" mt={2}>
              {txDetails.signersNote}
            </Typography>
          )}
          {isQueue && (
            <Box display="flex" alignItems="center" justifyContent="center" gap={1} mt={2}>
              {awaitingExecution ? (
                <ExecuteTxButton txSummary={txSummary} txDetails={txDetails} />
              ) : (
                <SignTxButton txSummary={txSummary} txDetails={txDetails} />
              )}
              <RejectTxButton txSummary={txSummary} />
            </Box>
          )}
        </div>
      )}
    </>
  )
}

const TxDetails = ({
  txSummary,
  txDetails,
}: {
  txSummary: TransactionSummary
  txDetails: TransactionDetails
}): ReactElement => {
  return (
    <div className={css.container}>
      <TxDetailsBlock txSummary={txSummary} txDetails={txDetails} />
    </div>
  )
}

export default TxDetails
