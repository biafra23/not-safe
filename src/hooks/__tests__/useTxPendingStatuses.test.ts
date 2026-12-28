import { act, renderHook } from '@/tests/test-utils'
import { hexlify, hexZeroPad } from 'ethers/lib/utils'
import * as useSwarmHistory from '@/hooks/useSwarmHistory'
import * as web3 from '@/hooks/wallets/web3'
import useTxPendingStatuses, { LOST_AFTER } from '@/hooks/useTxPendingStatuses'
import * as useSafeInfo from '@/hooks/useSafeInfo'
import * as useTxHistory from '@/hooks/useTxHistory'
import { setSwarmStatus } from '@/services/ethswarm/status'
import * as txEvents from '@/services/tx/txEvents'
import { PendingStatus } from '@/store/pendingTxsSlice'
import { buildMultisigTxId } from '@/utils/tx-id'

const ADDRESS = '0x0000000000000000000000000000000000000001'
const SENT_AT = 1_700_000_000_000
const [KEY, OTHER] = ['0xaa', '0xbb']
const txId = buildMultisigTxId(ADDRESS, KEY)

describe('a transaction sent where the network is read from Swarm', () => {
  const dispatched = jest.spyOn(txEvents, 'txDispatch')

  const run = async (state: {
    nonce?: number
    /** Of the block, where the Safe that is shown is still that of an earlier one */
    newestNonce?: number
    minutes: number
    executed?: string
    snapshotReason?: string
    history?: object
  }) => {
    dispatched.mockClear()
    const { nonce = 7, newestNonce = nonce, minutes, executed, snapshotReason, history } = state
    jest
      .spyOn(web3, 'useWeb3ReadOnly')
      .mockReturnValue({ call: async () => hexZeroPad(hexlify(newestNonce), 32) } as any)
    const loaded = history && { items: [], isLoading: false, missing: [], gaps: [], ...history }
    jest.spyOn(useSwarmHistory, 'useSwarmHistoryState').mockReturnValue({ safeAddress: ADDRESS, state: loaded } as any)
    const safe = { chainId: '1', nonce, address: { value: ADDRESS } }
    jest.spyOn(useSafeInfo, 'default').mockReturnValue({ safe, safeAddress: ADDRESS } as any)
    const data = executed && {
      type: 'TRANSACTION',
      transaction: { id: buildMultisigTxId(ADDRESS, executed), executionInfo: { type: 'MULTISIG', nonce: 7 } },
    }
    jest.spyOn(useTxHistory, 'default').mockReturnValue({ data: data ? [data] : [], loading: false } as any)
    const base = { timestamp: SENT_AT / 1000 + minutes * 60, snapshotReason }
    setSwarmStatus({ state: 'ready', base, node: '', sources: {}, failures: {} } as any)
    const pending = {
      chainId: '1',
      safeAddress: ADDRESS,
      status: PendingStatus.PROCESSING,
      txHash: '0x1',
      sentAt: SENT_AT,
    }
    const addedTxs = { 1: { [ADDRESS]: { [KEY]: { data: { nonce: 7 }, signatures: {}, timestamp: 0 } } } }
    const { unmount } = renderHook(() => useTxPendingStatuses(), {
      initialReduxState: { pendingTxs: { [txId]: pending }, addedTxs } as any,
    })
    await act(async () => {})
    unmount()
    return dispatched.mock.calls.map(([event, detail]) => [event, (detail as any).txId, (detail as any).error?.message])
  }

  afterAll(() => {
    setSwarmStatus(undefined)
    jest.restoreAllMocks()
  })

  it('is lost only by a state that is that much later', async () => {
    const minutes = LOST_AFTER / 60_000
    expect(await run({ minutes })).toEqual([])
    expect(await run({ minutes: minutes + 1 })).toEqual([
      ['FAILED', txId, expect.stringContaining('within 30 minutes')],
    ])
    // Executed, and the history will have it. Or nothing is known of now
    expect(await run({ minutes: 90, nonce: 8 })).toEqual([])
    expect(await run({ minutes: 90, snapshotReason: 'of a test' })).toEqual([])
  })

  it('is not lost by a Safe that is still shown as of an earlier block', async () => {
    expect(await run({ minutes: 90, nonce: 7, newestNonce: 8 })).toEqual([])
  })

  it('has failed when the history has it as failed, not when it only lacks it', async () => {
    const item = { kind: 'execution', safeTxHash: KEY, isSuccess: false }
    expect(await run({ minutes: 20, nonce: 8, history: { items: [item] } })).toEqual([
      ['FAILED', txId, expect.stringContaining('what it does failed')],
    ])
    expect(await run({ minutes: 20, nonce: 8, history: { items: [{ ...item, isSuccess: true }] } })).toEqual([])

    // It may be in a newer block than the history, or in a gap
    const upTo = { block: 1, timestamp: SENT_AT / 1000 + 90 * 60 }
    expect(await run({ minutes: 100, nonce: 8, history: { upTo } })).toEqual([])
  })

  it('has failed when another one has its nonce', async () => {
    expect(await run({ minutes: 20, nonce: 8, executed: OTHER })).toEqual([
      ['FAILED', txId, expect.stringContaining('Another transaction with nonce 7')],
    ])
    expect(await run({ minutes: 20, nonce: 8, executed: KEY })).toEqual([])
  })
})
