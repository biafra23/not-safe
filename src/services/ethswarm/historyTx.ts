import {
  ConflictType,
  type Custom,
  type DataDecoded,
  DetailedExecutionInfoType,
  Operation,
  type SettingsInfo,
  SettingsInfoType,
  TransactionInfoType,
  type TransactionInfo,
  TransactionListItemType,
  TransactionStatus,
  TransactionTokenType,
  type Transfer as TransferTxInfo,
  TransferDirection,
} from '@safe-global/safe-gateway-typescript-sdk'
import {
  getCreateCallDeployments,
  getMultiSendCallOnlyDeployments,
  getMultiSendDeployments,
  getSignMessageLibDeployments,
  type SingletonDeploymentV2,
} from '@safe-global/safe-deployments'
import { constants } from 'ethers'
import { hexDataLength } from 'ethers/lib/utils'
import type { SafeTransactionData } from '@safe-global/safe-core-sdk-types'
import chains from '@/config/chains'
import { type DetailedTransaction, isTrustedTransfer, type TransactionDetails } from '@/utils/transaction-guards'
import { addressEx, sameAddress } from '@/utils/addresses'
import { buildMultisigTxId } from '@/utils/tx-id'
import { KNOWN_TOKENS } from './knownTokens'
import type { Transfer } from './transfers'
import type { HistoryItem } from './historyLoader'

export type TokenMeta = {
  name?: string
  symbol?: string
  decimals?: number
  logoURI?: string
  /** Known to be what it says it is: anyone can send a token with any name and symbol */
  isTrusted: boolean
}
export type GetToken = (address: string) => TokenMeta | undefined

/**
 * A well-known token, which needs no token list. No other is trusted for its name: that the Safe called it does not
 * show that it is what it says it is, as owners also call spam, to sell it or to take back an approval.
 */
export const getKnownToken = (address: string): TokenMeta | undefined => {
  const token = KNOWN_TOKENS.find((item) => item.address === address.toLowerCase())
  return token && { ...token, isTrusted: true }
}

const NOT_FOUND =
  'The Safe logged this execution, but what it executed was not found in the transaction. ' +
  'A contract that puts the call together itself called the Safe.'
const SIGNERS_NOTE =
  'Who confirmed it is not shown: another contract called the Safe, and nothing in the transaction proves the signatures.'
const CHECKED_NOTE =
  'The Safe checked these from the top, as many as it needed then. Whoever executed the transaction can have added more.'
const MODULE_NOTE = 'A module executed this without the owners’ signatures.'

const getModuleNote = ({ isSuccess, moduleCall, delegate }: Extract<HistoryItem, { kind: 'module' }>): string => {
  if (!isSuccess) {
    return `${MODULE_NOTE} ${moduleCall ? `It called ${moduleCall.to} and` : 'It'} failed, so it moved nothing.`
  }
  if (delegate) return `${MODULE_NOTE} It is a payment out of the spending limit of ${delegate}.`
  if (!moduleCall) {
    return (
      `${MODULE_NOTE} Its receipt shows the tokens it moved, but not other calls, nor whether it sent ETH: ` +
      'nothing in the transaction proves that.'
    )
  }
  const { to, data, operation } = moduleCall
  if (operation !== Operation.CALL) {
    return `${MODULE_NOTE} It ran the code of ${to} as the Safe. ETH that this code sent is not shown.`
  }
  return `${MODULE_NOTE} The Safe logged the call: to ${to}${hexDataLength(data) ? '' : ', without data'}.`
}

let delegateTargets: Set<string>

/** Safe's own libraries that are made to be called with DELEGATECALL */
const isTrustedDelegateTarget = (address: string): boolean => {
  if (!delegateTargets) {
    delegateTargets = new Set()
    const getters = [
      getMultiSendDeployments,
      getMultiSendCallOnlyDeployments,
      getSignMessageLibDeployments,
      getCreateCallDeployments,
    ]
    for (const getDeployments of getters) {
      for (const version of ['1.1.1', '1.3.0', '1.4.1']) {
        const deployment: SingletonDeploymentV2 | undefined = getDeployments({ version, network: chains.eth })
        const addresses = deployment?.networkAddresses[chains.eth] ?? []
        for (const item of [addresses].flat()) delegateTargets.add(item.toLowerCase())
      }
    }
  }
  return delegateTargets.has(address.toLowerCase())
}

const toTransferInfo = (transfer: Transfer, getToken: GetToken): TransferTxInfo['transferInfo'] => {
  const { value } = transfer
  if (transfer.type === 'eth') return { type: TransactionTokenType.NATIVE_COIN, value }

  const token = getToken(transfer.token)
  const common = {
    tokenAddress: transfer.token,
    tokenName: token?.name,
    tokenSymbol: token?.symbol,
    logoUri: token?.logoURI,
  }
  if (transfer.type === 'erc20') {
    // What is moved without a value is made to look like a transfer of the Safe, to be copied from by mistake
    const decimals = token?.decimals
    // Such as of a collection that the user added, until they are read
    const isKnown = decimals !== undefined
    const trusted = !!token?.isTrusted && isKnown && value !== '0'
    const tokenSymbol = (isKnown && token?.symbol) || 'of an unknown token'
    return { type: TransactionTokenType.ERC20, ...common, tokenSymbol, decimals, value, trusted }
  }
  const { tokenId, type } = transfer
  // An ERC-1155 token has an amount as well. There is no type for it
  const trusted = !!token?.isTrusted
  const info = { type: TransactionTokenType.ERC721 as const, ...common, tokenId, trusted }
  return { ...info, ...(type === 'erc1155' && { value }) }
}

const toTransferTxInfo = (safeAddress: string, transfer: Transfer, getToken: GetToken): TransferTxInfo => ({
  type: TransactionInfoType.TRANSFER,
  sender: addressEx(transfer.from),
  recipient: addressEx(transfer.to),
  direction: sameAddress(transfer.from, safeAddress) ? TransferDirection.OUTGOING : TransferDirection.INCOMING,
  transferInfo: toTransferInfo(transfer, getToken),
})

const getSettingsInfo = ({ method, parameters = [] }: DataDecoded): SettingsInfo | undefined => {
  const values = parameters.map(({ value }) => String(value))
  switch (method) {
    case 'addOwnerWithThreshold':
      return { type: SettingsInfoType.ADD_OWNER, owner: addressEx(values[0]), threshold: Number(values[1]) }
    case 'removeOwner':
      return { type: SettingsInfoType.REMOVE_OWNER, owner: addressEx(values[1]), threshold: Number(values[2]) }
    case 'swapOwner':
      return { type: SettingsInfoType.SWAP_OWNER, oldOwner: addressEx(values[1]), newOwner: addressEx(values[2]) }
    case 'changeThreshold':
      return { type: SettingsInfoType.CHANGE_THRESHOLD, threshold: Number(values[0]) }
    case 'enableModule':
      return { type: SettingsInfoType.ENABLE_MODULE, module: addressEx(values[0]) }
    case 'disableModule':
      return { type: SettingsInfoType.DISABLE_MODULE, module: addressEx(values[1]) }
    case 'setFallbackHandler':
      return { type: SettingsInfoType.SET_FALLBACK_HANDLER, handler: addressEx(values[0]) }
    case 'changeMasterCopy':
      return { type: SettingsInfoType.CHANGE_IMPLEMENTATION, implementation: addressEx(values[0]) }
    case 'setGuard':
      return values[0] === constants.AddressZero
        ? { type: SettingsInfoType.DELETE_GUARD }
        : { type: SettingsInfoType.SET_GUARD, guard: addressEx(values[0]) }
  }
}

/** Of `transfer(address,uint256)`. Others have the same name and different parameters */
const TRANSFER_SELECTOR = '0xa9059cbb'

/** The transfer a call is, as its receipt has it, or, as a failed call leaves none, as its data asks for it. */
const getCalledTransfer = (
  safeAddress: string,
  { to, value, data }: SafeTransactionData,
  { transfers, isSuccess }: { transfers: Transfer[]; isSuccess: boolean },
  decoded?: DataDecoded,
): Transfer | undefined => {
  if (hexDataLength(data) === 0) return { type: 'eth', from: safeAddress, to, value }
  if (value !== '0' || !decoded || !['transfer', 'transferFrom', 'safeTransferFrom'].includes(decoded.method)) return

  if (isSuccess) {
    const moved = transfers.filter((item) => item.type !== 'eth' && sameAddress(item.token, to))
    return moved.length === 1 ? moved[0] : undefined
  }
  const [recipient, amount] = decoded.parameters ?? []
  if (!data.startsWith(TRANSFER_SELECTOR) || !recipient || !amount) return
  return { type: 'erc20', token: to, from: safeAddress, to: String(recipient.value), value: String(amount.value) }
}

const getCallInfo = (
  safeAddress: string,
  safeTx: SafeTransactionData,
  item: { transfers: Transfer[]; isSuccess: boolean },
  getToken: GetToken,
  decoded?: DataDecoded,
): { txInfo: TransactionInfo; shown?: Transfer } => {
  const { to, value, data } = safeTx
  const isCall = safeTx.operation.valueOf() === Operation.CALL
  const dataSize = hexDataLength(data)
  const isCancellation = isCall && sameAddress(to, safeAddress) && dataSize === 0 && value === '0'

  if (isCall && !isCancellation) {
    if (sameAddress(to, safeAddress) && decoded) {
      const settingsInfo = getSettingsInfo(decoded)
      if (settingsInfo) {
        return { txInfo: { type: TransactionInfoType.SETTINGS_CHANGE, dataDecoded: decoded, settingsInfo } }
      }
    }
    const shown = getCalledTransfer(safeAddress, safeTx, item, decoded)
    if (shown) return { txInfo: toTransferTxInfo(safeAddress, shown, getToken), shown }
  }

  const actionCount = decoded?.method === 'multiSend' ? decoded.parameters?.[0].valueDecoded?.length : undefined
  const token = getToken(to)
  const txInfo: Custom = {
    type: TransactionInfoType.CUSTOM,
    to: {
      ...addressEx(to),
      ...(token?.isTrusted && { name: token.name, logoUri: token.logoURI }),
      ...(actionCount !== undefined && isTrustedDelegateTarget(to) && { name: 'Batch' }),
    },
    dataSize: dataSize.toString(),
    value,
    methodName: decoded?.method ?? (dataSize >= 4 ? data.slice(0, 10) : undefined),
    ...(actionCount !== undefined && { actionCount }),
    isCancellation,
  }
  return { txInfo }
}

/** A history item as the app's transaction components show it. `decoded` is that of the call it executed. */
export const toDetailedTransaction = (
  safeAddress: string,
  item: HistoryItem,
  getToken: GetToken,
  decoded?: DataDecoded,
): DetailedTransaction => {
  const timestamp = item.timestamp * 1000
  const isSuccess = item.kind === 'transfer' || item.isSuccess
  const txStatus = isSuccess ? TransactionStatus.SUCCESS : TransactionStatus.FAILED
  const toInfo = (transfer: Transfer) => toTransferTxInfo(safeAddress, transfer, getToken)

  const build = (
    id: string,
    txInfo: TransactionInfo,
    executionInfo?: DetailedTransaction['transaction']['executionInfo'],
    details?: Partial<TransactionDetails>,
  ): DetailedTransaction => ({
    type: TransactionListItemType.TRANSACTION,
    conflictType: ConflictType.NONE,
    transaction: { id, timestamp, txStatus, txInfo, executionInfo },
    details: {
      safeAddress,
      txId: id,
      executedAt: timestamp,
      txStatus,
      txInfo,
      txHash: item.txHash,
      ...details,
    } as TransactionDetails,
  })

  if (item.kind === 'transfer') return build(item.id, toInfo(item.transfers[0]))

  if (item.kind === 'module') {
    const { module, transfers, moduleCall } = item
    const txInfo: Custom = {
      type: TransactionInfoType.CUSTOM,
      to: { ...addressEx(module), name: 'Module transaction' },
      dataSize: '0',
      value: '0',
      isCancellation: false,
    }
    const executionInfo = { type: DetailedExecutionInfoType.MODULE as const, address: addressEx(module) }
    const moved = transfers.map(toInfo)
    // The app trusts what stands for a whole module transaction
    // Nor may it stand for a call that did more, or that could
    const isMore =
      !!moduleCall &&
      (moduleCall.operation !== Operation.CALL || (moduleCall.value !== '0' && hexDataLength(moduleCall.data) > 0))
    const isTransfer = moved.length === 1 && isTrustedTransfer(moved[0]) && !isMore
    return build(item.id, isTransfer ? moved[0] : txInfo, executionInfo, {
      note: getModuleNote(item),
      transfers: moved,
      txData: moduleCall && {
        hexData: moduleCall.data,
        to: addressEx(moduleCall.to),
        value: moduleCall.value,
        operation: moduleCall.operation,
        trustedDelegateCallTarget: isTrustedDelegateTarget(moduleCall.to),
      },
    })
  }

  const { safeTx, confirmations } = item.call ?? {}
  const { txInfo, shown } = safeTx
    ? getCallInfo(safeAddress, safeTx, item, getToken, decoded)
    : getCallInfo(safeAddress, UNKNOWN_CALL, item, getToken)

  const executionInfo = {
    type: DetailedExecutionInfoType.MULTISIG as const,
    // Without the call there is only a count, which proves nothing. The app shows no nonce then
    nonce: safeTx?.nonce as number,
    // Not known: the threshold may have been another then
    confirmationsRequired: 0,
    confirmationsSubmitted: Math.max(1, confirmations?.length ?? 0),
    missingSigners: [],
  }
  return build(buildMultisigTxId(safeAddress, item.safeTxHash), txInfo, executionInfo, {
    ...(!safeTx && { note: NOT_FOUND }),
    ...(safeTx && !confirmations && { signersNote: SIGNERS_NOTE }),
    ...(confirmations && confirmations.length > 1 && { signersNote: CHECKED_NOTE }),
    transfers: item.transfers.filter((transfer) => transfer !== shown).map(toInfo),
    txData: safeTx && {
      hexData: safeTx.data,
      dataDecoded: decoded,
      to: addressEx(safeTx.to),
      value: safeTx.value,
      operation: safeTx.operation.valueOf(),
      trustedDelegateCallTarget: isTrustedDelegateTarget(safeTx.to),
    },
    detailedExecutionInfo: {
      type: DetailedExecutionInfoType.MULTISIG,
      submittedAt: 0,
      nonce: executionInfo.nonce,
      safeTxGas: safeTx?.safeTxGas.toString() ?? '0',
      baseGas: safeTx?.baseGas.toString() ?? '0',
      gasPrice: safeTx?.gasPrice.toString() ?? '0',
      gasToken: safeTx?.gasToken ?? constants.AddressZero,
      refundReceiver: addressEx(safeTx?.refundReceiver ?? constants.AddressZero),
      safeTxHash: item.safeTxHash,
      signers: [],
      confirmationsRequired: 0,
      confirmations: (confirmations ?? []).map(({ signer, signature }) => ({
        signer: addressEx(signer),
        signature,
        submittedAt: timestamp,
      })),
      trusted: true,
      executor: addressEx(item.sender),
    },
  })
}

// Its address is what the app shows as an unknown contract
const UNKNOWN_CALL = {
  to: '0x',
  value: '0',
  data: '0x',
  operation: Operation.DELEGATE,
} as unknown as SafeTransactionData
