import { act, renderHook } from '@/tests/test-utils'
import * as useSafeInfo from '@/hooks/useSafeInfo'
import * as swarmHistory from '@/hooks/useSwarmHistory'
import { useSentTransactions } from '@/hooks/useSwarmHead'
import type { HistoryState } from '@/services/ethswarm/historyLoader'
import { setSwarmStatus } from '@/services/ethswarm/status'
import { type RootState, useAppSelector } from '@/store'
import { selectPendingTxs } from '@/store/pendingTxsSlice'
import { TxEvent, txSubscribe } from '@/services/tx/txEvents'
import { normalizeTxId } from '@/utils/tx-id'

const SAFE = '0x0000000000000000000000000000000000005AFE'
const TX = `0x${'ab'.repeat(32)}`
const base = { block: 200, blockHash: '0x1', timestamp: 1, firstBlock: 1, lastBlock: 100, lastTimestamp: 1 }

describe('useSentTransactions', () => {
  const lookAtHead = jest.fn()
  const stopHead = jest.fn()

  const setup = (nonce: number, items: unknown[] = [], notFound?: string[], hasFirstPage = true) => {
    jest.spyOn(useSafeInfo, 'default').mockReturnValue({
      ...{ safe: { chainId: '1', nonce }, safeAddress: SAFE, safeLoaded: true, safeLoading: false },
    } as any)
    jest.spyOn(swarmHistory, 'useSwarmHistoryState').mockReturnValue({
      ...{
        safeAddress: SAFE,
        loader: { lookAtHead, stopHead } as any,
        state: {
          items,
          notFound,
          hasFirstPage,
          upTo: { block: 100 },
        } as unknown as HistoryState,
      },
    })
    const initialReduxState = {
      addedTxs: { 1: { [SAFE]: { [TX]: { data: { nonce: 7 }, signatures: {} } } } },
      pendingTxs: {
        [normalizeTxId(`multisig_${SAFE}_${TX}`)]: {
          chainId: '1',
          safeAddress: SAFE,
          status: 'PROCESSING',
          groupKey: 'batch',
        },
      },
    } as unknown as Partial<RootState>
    return renderHook(
      () => {
        useSentTransactions()
        return Object.keys(useAppSelector(selectPendingTxs))
      },
      { initialReduxState },
    )
  }
  const setBase = (change = {}) =>
    setSwarmStatus({
      ...{ state: 'ready', base: { ...base, ...change }, node: '', failures: {} },
      sources: { from: 'build', reason: '' },
    })

  beforeEach(() => {
    lookAtHead.mockClear()
    stopHead.mockClear()
    setBase()
  })

  it('waits for the index first, which can have it', () => {
    setup(8, [], undefined, false)
    expect(lookAtHead.mock.calls).toEqual([[{ kind: 'check' }]])
  })

  it('does not look for one that is not in the newest blocks, as a later one is final', () => {
    const later = { kind: 'execution', safeTxHash: '0x1', block: 100, call: { safeTx: { nonce: 8 } } }
    setup(9, [later])
    expect(lookAtHead.mock.calls).toEqual([[{ kind: 'check' }]])
    lookAtHead.mockClear()
    setup(9, [{ ...later, block: 101 }])
    expect(lookAtHead.mock.calls).toEqual([[{ kind: 'find', safeTxHash: TX, nonce: 7 }]])
  })

  it('looks for one that was sent once its nonce is used, at each newer block', () => {
    const { unmount } = setup(8)
    expect(lookAtHead.mock.calls).toEqual([[{ kind: 'find', safeTxHash: TX, nonce: 7 }]])
    act(() => setBase({ blockHash: '0x2' }))
    expect(lookAtHead).toHaveBeenCalledTimes(2)
    expect(stopHead).not.toHaveBeenCalled()
    unmount()
    expect(stopHead).toHaveBeenCalledWith(true)
  })

  it('only checks what is listed before that, and once it is found', () => {
    setup(7)
    setup(8, [{ kind: 'execution', safeTxHash: TX }])
    // Another one has its nonce, or it is in none of the newest blocks
    setup(8, [{ kind: 'execution', safeTxHash: '0x1', call: { safeTx: { nonce: 7 } } }])
    setup(8, [], [TX])
    expect(lookAtHead.mock.calls).toEqual(Array(4).fill([{ kind: 'check' }]))
  })

  it('gives up one that failed, or whose nonce another one used, once that is final', () => {
    const failed = { kind: 'execution', safeTxHash: TX, isSuccess: false }
    const other = { kind: 'execution', safeTxHash: '0x1', isSuccess: true, call: { safeTx: { nonce: 7 } } }
    const errors: string[] = []
    const unsubscribe = txSubscribe(TxEvent.FAILED, ({ error, groupKey }) =>
      errors.push(`${groupKey}: ${error.message}`),
    )
    const count = (item: object) => {
      localStorage.clear()
      return setup(8, [item]).result.current.length
    }
    expect(count({ ...failed, block: 101 })).toBe(1)
    expect(count({ ...failed, block: 100 })).toBe(0)
    expect(count({ ...other, block: 101 })).toBe(1)
    expect(count({ ...other, block: 100 })).toBe(0)
    expect(count({ ...failed, isSuccess: true, block: 100 })).toBe(1)
    expect(errors).toEqual(['batch: It was executed and failed', 'batch: Another transaction used its nonce'])
    unsubscribe()
  })

  it('does nothing where an older block is shown', () => {
    setBase({ snapshotReason: 'this node has no newer ones' })
    setup(8)
    expect(lookAtHead).not.toHaveBeenCalled()
  })
})
