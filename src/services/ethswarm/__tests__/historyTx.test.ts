import { getMultiSendCallOnlyDeployment } from '@safe-global/safe-deployments'
import { constants } from 'ethers'
import { getAddress, hexZeroPad, id, Interface } from 'ethers/lib/utils'
import { ERC20__factory } from '@/types/contracts'
import { Safe__factory } from '@/types/contracts/factories/@safe-global/safe-deployments/dist/assets/v1.4.1'
import { decodeCall } from '@/services/tx/decodeCall'
import { getFunctionSignature } from '@/utils/hash-lookup'
import { isTrustedTransfer } from '@/utils/transaction-guards'
import { isTrustedTx } from '@/utils/transactions'
import type { Transfer } from '../transfers'
import type { HistoryItem } from '../historyLoader'
import { type GetToken, getKnownToken, toDetailedTransaction } from '../historyTx'

jest.mock('@/utils/hash-lookup', () => ({ getFunctionSignature: jest.fn(async () => null) }))

const address = (n: number) => getAddress(hexZeroPad(`0x${n.toString(16)}`, 20))
const SAFE = address(0x5afe)
const OTHER = address(0x99)
const USDC = address(0x70)
const SPAM = address(0x71)

const getToken: GetToken = (token) =>
  token === USDC ? { name: 'USD Coin', symbol: 'USDC', decimals: 6, isTrusted: true } : undefined
const iface = Safe__factory.createInterface()
const erc20 = ERC20__factory.createInterface()

const common = { txHash: id('tx'), block: 1, timestamp: 1000, sender: OTHER }

const execute = async (
  call: { to: string; value?: string; data?: string; operation?: number },
  { isSuccess = true, transfers = [] as Transfer[], isProved = true } = {},
) => {
  const safeTx = {
    ...{ value: '0', data: '0x', operation: 0, safeTxGas: '0', baseGas: '0', gasPrice: '0', nonce: 7 },
    ...{ gasToken: constants.AddressZero, refundReceiver: constants.AddressZero },
    ...call,
  }
  const item: HistoryItem = {
    ...{
      ...common,
      id: 'a',
      kind: 'execution',
      isSuccess,
      safeTxHash: id('safe'),
      input: '0x',
      isDirect: true,
      transfers,
    },
    call: { safeTx, ...(isProved && { confirmations: [{ signer: OTHER, signature: '0x12' }] }) },
  }
  return toDetailedTransaction(SAFE, item, getToken, await decodeCall(safeTx.data))
}

const receive = (transfer: Transfer) =>
  toDetailedTransaction(SAFE, { ...common, id: 'b', kind: 'transfer', transfers: [transfer] }, getToken)

describe('toDetailedTransaction', () => {
  it('shows ETH and token transfers with what moved', async () => {
    const { transaction, details } = await execute({ to: OTHER, value: '5' })
    expect(transaction).toMatchObject({
      timestamp: 1_000_000,
      txStatus: 'SUCCESS',
      executionInfo: { nonce: 7, confirmationsSubmitted: 1 },
      txInfo: { type: 'Transfer', direction: 'OUTGOING', transferInfo: { type: 'NATIVE_COIN', value: '5' } },
    })
    expect(details.detailedExecutionInfo.confirmations).toMatchObject([{ signer: { value: OTHER }, signature: '0x12' }])

    const data = erc20.encodeFunctionData('transfer', [OTHER, 3])
    const moved: Transfer = { type: 'erc20', token: USDC, from: SAFE, to: OTHER, value: '2' }
    const sent = await execute({ to: USDC, data }, { transfers: [moved] })
    // As the receipt has it, which is not always what was asked for
    expect(sent.transaction.txInfo).toMatchObject({ transferInfo: { tokenSymbol: 'USDC', decimals: 6, value: '2' } })
    expect(sent.details.transfers).toEqual([])
  })

  it('shows a failed transfer as failed, with what it asked for', async () => {
    const data = erc20.encodeFunctionData('transfer', [OTHER, 3])
    const { transaction } = await execute({ to: USDC, data }, { isSuccess: false })
    expect(transaction).toMatchObject({ txStatus: 'FAILED', txInfo: { transferInfo: { value: '3' } } })
  })

  it('takes no other function with the name for a transfer', async () => {
    const others = {
      'transfer(address)': [OTHER],
      'transfer(uint256)': [3],
      'transfer(address,bytes)': [OTHER, '0x12'],
    }
    for (const [signature, args] of Object.entries(others)) {
      // From the signature database, which has whatever anyone added
      jest.mocked(getFunctionSignature).mockResolvedValue(signature)
      const data = new Interface([`function ${signature}`]).encodeFunctionData('transfer', args)
      const { transaction, details } = await execute({ to: USDC, data }, { isSuccess: false })
      expect(details.txData?.dataDecoded?.method).toBe('transfer')
      expect(transaction.txInfo).toMatchObject({ type: 'Custom', methodName: 'transfer' })
    }
    jest.mocked(getFunctionSignature).mockResolvedValue(null)
  })

  it.each([
    ['addOwnerWithThreshold', [OTHER, 2], { type: 'ADD_OWNER', owner: { value: OTHER }, threshold: 2 }],
    ['removeOwner', [address(1), OTHER, 1], { type: 'REMOVE_OWNER', owner: { value: OTHER }, threshold: 1 }],
    [
      'swapOwner',
      [address(1), OTHER, address(2)],
      { type: 'SWAP_OWNER', oldOwner: { value: OTHER }, newOwner: { value: address(2) } },
    ],
    ['changeThreshold', [3], { type: 'CHANGE_THRESHOLD', threshold: 3 }],
    ['enableModule', [OTHER], { type: 'ENABLE_MODULE', module: { value: OTHER } }],
    ['disableModule', [address(1), OTHER], { type: 'DISABLE_MODULE', module: { value: OTHER } }],
    ['setGuard', [OTHER], { type: 'SET_GUARD', guard: { value: OTHER } }],
    ['setGuard', [constants.AddressZero], { type: 'DELETE_GUARD' }],
    ['setFallbackHandler', [OTHER], { type: 'SET_FALLBACK_HANDLER', handler: { value: OTHER } }],
  ])('shows %s as a settings change', async (method, args, settingsInfo) => {
    const data = iface.encodeFunctionData(method as any, args as any)
    expect((await execute({ to: SAFE, data })).transaction.txInfo).toMatchObject({
      type: 'SettingsChange',
      dataDecoded: { method },
      settingsInfo,
    })
    // The same call of another contract changes nothing here
    expect((await execute({ to: OTHER, data })).transaction.txInfo).toMatchObject({
      type: 'Custom',
      methodName: method,
    })
  })

  it('shows batches, rejections, and calls that are not known', async () => {
    const data = `0x8d80ff0a${'20'.padStart(64, '0')}${'0'.repeat(64)}`
    const to = getMultiSendCallOnlyDeployment({ version: '1.3.0', network: '1' })!.defaultAddress
    const batch = await execute({ to, data, operation: 1 })
    expect(batch.transaction.txInfo).toMatchObject({ methodName: 'multiSend', actionCount: 0 })
    expect(batch.details.txData?.trustedDelegateCallTarget).toBe(true)
    expect((await execute({ to: OTHER, data, operation: 1 })).details.txData?.trustedDelegateCallTarget).toBe(false)

    expect((await execute({ to: SAFE })).transaction.txInfo).toMatchObject({ isCancellation: true })
    const unknown = await execute({ to: OTHER, data: '0x1234567899' })
    expect(unknown.transaction.txInfo).toMatchObject({ methodName: '0x12345678', dataSize: '5' })
    expect(unknown.details.txData).toMatchObject({ hexData: '0x1234567899', dataDecoded: undefined })
  })

  it('says so when what was executed is not known', () => {
    const base = { ...common, transfers: [], isSuccess: true }
    const lost: HistoryItem = { ...base, id: 'c', kind: 'execution', safeTxHash: id('x'), input: '0x', isDirect: true }
    const shown = toDetailedTransaction(SAFE, lost, getToken)
    expect(shown.details.note).toContain('not found')
    // Not 0, which is a nonce as well
    expect(shown.transaction.executionInfo).toMatchObject({ nonce: undefined })

    const byModule: HistoryItem = { ...base, id: 'd', kind: 'module', module: OTHER }
    const { transaction, details } = toDetailedTransaction(SAFE, byModule, getToken)
    expect(transaction.executionInfo).toEqual({ type: 'MODULE', address: { value: OTHER } })
    expect(details.note).toContain('nor whether it sent ETH')
  })

  it('shows what a module did, and says how far that is proved', () => {
    const eth: Transfer = { type: 'eth', from: SAFE, to: OTHER, value: '5' }
    const show = (more: object) =>
      toDetailedTransaction(
        SAFE,
        { ...common, id: 'h', kind: 'module', module: SPAM, isSuccess: true, transfers: [eth], ...more } as HistoryItem,
        getToken,
      )
    const moduleCall = { to: OTHER, value: '5', data: '0x', operation: 0 }

    const plain = show({ moduleCall })
    expect(plain.transaction.txInfo).toMatchObject({
      type: 'Transfer',
      direction: 'OUTGOING',
      recipient: { value: OTHER },
    })
    expect(plain.details.note).toContain(`to ${OTHER}, without data`)
    expect(plain.details.txData).toMatchObject({ value: '5', operation: 0, to: { value: OTHER } })

    // More than a transfer
    expect(show({ moduleCall: { ...moduleCall, data: '0x12' } }).transaction.txInfo.type).toBe('Custom')
    const usdc: Transfer = { type: 'erc20', token: USDC, from: SAFE, to: OTHER, value: '1' }
    const ran = { ...moduleCall, value: '0', data: '0x12' }
    expect(show({ moduleCall: { ...ran, operation: 1 }, transfers: [usdc] }).transaction.txInfo.type).toBe('Custom')
    // Such as ETH that the Safe got for WETH
    const got = show({ moduleCall: ran, transfers: [{ ...eth, from: OTHER, to: SAFE }] })
    expect(got.transaction.txInfo).toMatchObject({ type: 'Transfer', direction: 'INCOMING' })
    expect(show({ delegate: OTHER }).details.note).toContain(`spending limit of ${OTHER}`)
    expect(show({ moduleCall: { ...moduleCall, operation: 1 }, transfers: [] }).details.note).toContain('is not shown')
    expect(show({ isSuccess: false, transfers: [] }).details.note).toContain('failed')
  })

  it('knows large tokens without a list, and no others', () => {
    const LINK = '0x514910771AF9Ca656af840dff83E8264EcF986CA'
    expect(getKnownToken(LINK)).toMatchObject({ symbol: 'LINK', decimals: 18, isTrusted: true })
    expect(getKnownToken(SPAM)).toBeUndefined()
  })

  it('says so when nothing proves who confirmed', async () => {
    const { details, transaction } = await execute({ to: OTHER, value: '5' }, { isProved: false })
    expect(details.detailedExecutionInfo.confirmations).toEqual([])
    expect(details.signersNote).toContain('another contract called the Safe')
    expect(transaction.executionInfo).toMatchObject({ nonce: 7, confirmationsSubmitted: 1 })
    expect((await execute({ to: OTHER, value: '5' })).details.signersNote).toBeUndefined()
  })

  it('says that the Safe checked only the signatures it needed', () => {
    const confirmations = [{ signer: OTHER, signature: '0x12' }, { signer: SPAM }]
    const safeTx = {
      to: OTHER,
      value: '5',
      data: '0x',
      operation: 0,
      nonce: 7,
      safeTxGas: 0,
      baseGas: 0,
      gasPrice: 0,
    } as any
    const item = { ...common, id: 'g', kind: 'execution', isSuccess: true, safeTxHash: id('safe'), transfers: [] }
    const { details } = toDetailedTransaction(SAFE, { ...item, call: { safeTx, confirmations } } as any, getToken)
    expect(details.signersNote).toContain('as many as it needed then')
  })

  it('warns of NFTs that nobody asked for', () => {
    const nft: Transfer = { type: 'erc721', token: SPAM, from: OTHER, to: SAFE, tokenId: '1' } as any
    expect(isTrustedTx(receive(nft).transaction)).toBe(false)
    expect(isTrustedTx(receive({ ...nft, token: USDC } as Transfer).transaction)).toBe(true)
    // Where nothing is known of it, as on other networks
    const { txInfo } = receive(nft).transaction as any
    expect(isTrustedTransfer({ ...txInfo, transferInfo: { ...txInfo.transferInfo, trusted: undefined } })).toBe(true)
  })

  it('trusts no unknown token that moved in an execution or by a module', async () => {
    const usdc: Transfer = { type: 'erc20', token: USDC, from: SAFE, to: OTHER, value: '1' }
    const spam: Transfer = { ...usdc, token: SPAM }
    const { details } = await execute({ to: OTHER, data: '0x12345678' }, { transfers: [usdc, spam] })
    expect(details.transfers?.map(isTrustedTransfer)).toEqual([true, false])

    const byModule = (transfer: Transfer) =>
      toDetailedTransaction(
        SAFE,
        { ...common, id: 'f', kind: 'module', module: OTHER, isSuccess: true, transfers: [transfer] },
        getToken,
      )
    expect(byModule(usdc).transaction.txInfo.type).toBe('Transfer')
    expect(byModule(spam).transaction.txInfo.type).toBe('Custom')
    expect(byModule(spam).details.transfers).toHaveLength(1)
  })

  it('warns of tokens that are not listed and of transfers without a value', () => {
    const token: Transfer = { type: 'erc20', token: USDC, from: OTHER, to: SAFE, value: '1' }
    expect(receive(token).transaction.txInfo).toMatchObject({ direction: 'INCOMING', sender: { value: OTHER } })
    expect(isTrustedTx(receive(token).transaction)).toBe(true)
    expect(isTrustedTx(receive({ ...token, token: SPAM }).transaction)).toBe(false)
    expect(isTrustedTx(receive({ ...token, from: SAFE, to: OTHER, value: '0' }).transaction)).toBe(false)
  })
})
