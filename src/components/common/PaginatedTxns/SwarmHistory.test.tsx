import { format } from 'date-fns'
import { fireEvent, render, waitFor } from '@/tests/test-utils'
import * as swarmHistory from '@/hooks/useSwarmHistory'
import type { HistoryItem, HistoryLoader, HistoryState } from '@/services/ethswarm/historyLoader'
import { getShownEstimate } from '@/services/ethswarm/format'
import { setFreedomSource, setSwarmStatus } from '@/services/ethswarm/status'
import { SwarmProvider } from '@/services/ethswarm/provider'
import * as web3 from '@/hooks/wallets/web3'
import SwarmHistory from './SwarmHistory'

const sources = { from: 'build', reason: 'this node does not have the catalog' } as const

const OTHER = '0x0000000000000000000000000000000000000099'
const SAFE = '0x0000000000000000000000000000000000005AFE'
const DAY = 24 * 60 * 60
const base = {
  block: 2000,
  blockHash: '0x',
  timestamp: 1797530231,
  firstBlock: 1000,
  lastBlock: 2000,
  lastTimestamp: 1797530231,
}

const received = (id: string, timestamp: number): HistoryItem => ({
  ...{ id, timestamp, kind: 'transfer', txHash: `0x${'12'.repeat(32)}`, block: 1, sender: OTHER },
  transfers: [{ type: 'eth', from: OTHER, to: SAFE, value: '100000000000000' }],
})

const loadMore = jest.fn()
const loadMissing = jest.fn()
const lookAtHead = jest.fn()
const stopHead = jest.fn()

const show = (state: Partial<HistoryState> = {}, block = base.block) => {
  setSwarmStatus({ state: 'ready', base: { ...base, block }, node: 'http://node', sources, failures: {} })
  jest.spyOn(swarmHistory, 'useSwarmHistoryState').mockReturnValue({
    safeAddress: SAFE,
    loader: { loadMore, loadMissing, lookAtHead, stopHead } as unknown as HistoryLoader,
    state: {
      items: [],
      isLoading: false,
      hasMore: false,
      missing: [],
      gaps: [],
      newerCount: 0,
      unreadableCount: 0,
      ...state,
    },
  })
  return render(<SwarmHistory />)
}

describe('SwarmHistory', () => {
  it('lists the items under their days', () => {
    const items = [received('a', 1797334980), received('b', 1797334970), received('c', 1797334980 - DAY)]
    const { container, getAllByTestId } = show({ items })
    expect(getAllByTestId('transaction-item')).toHaveLength(3)
    expect(container).toHaveTextContent('Received')
    expect(container.textContent?.match(/Dec \d+, 2026/g)).toHaveLength(2)
  })

  it('loads more when asked to, and says how much there is', () => {
    const { container, getByText } = show({
      ...{ hasMore: true, fromBlock: 1500, olderCount: 1 },
      items: [received('a', 1797334980)],
    })
    expect(container).toHaveTextContent('Shown back to Dec 15, 2026')
    expect(container).toHaveTextContent('This Safe executed 1 transaction before the oldest with details')
    fireEvent.click(getByText('Show older transactions'))
    expect(loadMore).toHaveBeenCalledTimes(1)
  })

  it('says where the history starts, and what is before', async () => {
    const provider = Object.assign(Object.create(SwarmProvider.prototype), { blockTime: async () => 1796515200 })
    jest.spyOn(web3, 'useMultiWeb3ReadOnly').mockReturnValue(provider)
    const { container } = show({ fromBlock: 1000, indexFirst: 900, olderCount: 12 })
    await waitFor(() => expect(container).toHaveTextContent(/since block 1,000 \(Dec \d, 2026, \d+:\d+ [AP]M \S+\)/))
    expect(container).toHaveTextContent(/index on this node starts at block 900 \(Dec/)
    expect(container).toHaveTextContent(
      'is read from verified blocks. This Safe executed 12 transactions before that. The',
    )
    expect(container).toHaveTextContent('No transactions in this period')
    expect(container).not.toHaveTextContent('Show older transactions')
  })

  it('says which blocks the index does not cover, before the list ends too', () => {
    const gaps = [{ first: 26_400_000, last: 26_499_839 }]
    const { container } = show({ gaps, hasMore: true, items: [received('a', 1797334980)] })
    expect(container).toHaveTextContent(
      /does not cover blocks 26,400,000 to 26,499,839 \(about .*2026.* to about .*2026/,
    )
  })

  it('says which older blocks the node returned no index of, and not that nothing was before', () => {
    const unread = { first: 0, last: 26_499_839 }
    const { container } = show({ unread, fromBlock: 26_499_840, indexFirst: 26_499_840 })
    expect(container).toHaveTextContent(/did not return the address index of blocks 0 to 26,499,839 \(about/)
    expect(container).not.toHaveTextContent('The address index on this node starts')
  })

  it('lists what only the index names apart from the verified ones, with no details', () => {
    const missing = [
      { block: 25_914_378, slot: 58, roles: 0x2e, mayAppear: true },
      { block: 25_914_378, slot: 7, roles: 0x28, mayAppear: true },
      { block: 12_965_000, slot: 3, roles: 0x08, mayAppear: false },
    ]
    const items = [
      { ...received('a', 1797334980), block: 26_000_000 },
      { ...received('b', 1797334970), block: 20_000_000 },
    ]
    const { container, getByText, getAllByTestId } = show({ items, missing, fromBlock: 26_000_000, olderCount: 2 })

    const rows = getAllByTestId('unread-transaction')
    expect(rows[0]).toHaveTextContent(
      /^Not verified, no details · about Sep [56], 2026, \d+ [AP]M \S+Block 25,914,378, /,
    )
    expect(rows[0]).toHaveTextContent(
      'transaction 58 in it. This Safe was called directly, logged an event, is named in',
    )
    expect(rows[1]).toHaveTextContent('This Safe was called by another contract, is named in an event.')
    expect(rows[2]).toHaveTextContent(/about Aug [456], 2021Block/)
    rows.forEach((row) => expect(row.querySelector('a, button')).toBeNull())

    const all = [...container.querySelectorAll('[data-testid=unread-transaction], [data-testid=transaction-item]')]
    expect(all.map((row) => row.getAttribute('data-testid')?.split('-')[0])).toEqual([
      ...['transaction', 'unread', 'unread', 'transaction', 'unread'],
    ])
    expect(container).toHaveTextContent('3 transactions are listed without details')
    expect(container).toHaveTextContent('2 transactions before the oldest with details')
    expect(container).toHaveTextContent('The number without details differs')
    fireEvent.click(getByText('Try again'))
    expect(loadMissing).toHaveBeenCalledTimes(1)

    const outOfReach = show({ fromBlock: 1000, missing: missing.slice(2), hasMore: true }).container
    expect(outOfReach).not.toHaveTextContent('Try again')
    expect(outOfReach).toHaveTextContent('1 transaction is listed without details, as its block is not')
    expect(outOfReach).toHaveTextContent(/Shown back to about Aug [456], 2021/)
  })

  it('gives those without details days of their own, as estimates', () => {
    // The estimate for block 26,000,000 is this day
    const day = getShownEstimate(26_000_000).time
    const missing = [26_000_000, 25_999_999, 25_900_000].map((block) => ({
      ...{ block, slot: 1, roles: 0x08, mayAppear: false },
    }))
    const items = [
      { ...received('a', day), block: 26_000_001 },
      { ...received('b', day), block: 25_950_000 },
    ]
    const { container } = show({ items, missing })
    const label = (time: number) => format(new Date(time * 1000), 'MMM d, yyyy')
    const all = [...container.querySelectorAll('.container > span, [data-testid$=-transaction], [data-testid$=-item]')]
    expect(all.map((row) => row.getAttribute('data-testid') ?? row.textContent)).toEqual([
      ...[label(day), 'transaction-item'],
      ...[`about ${label(day)}`, 'unread-transaction', 'unread-transaction'],
      ...[label(day), 'transaction-item'],
      ...[`about ${label(getShownEstimate(25_900_000).time)}`, 'unread-transaction'],
    ])
  })

  it('says that an event of the Safe cannot be shown', () => {
    expect(show({ unreadableCount: 1 }).container).toHaveTextContent('1 event that this Safe logged cannot be shown')
  })

  it('warns that the state is older than the newest executions', () => {
    expect(show({ newerCount: 3 }).container).toHaveTextContent('3 transactions were executed after block 2,000')
  })

  it('offers to go on after an error', () => {
    const { container } = show({ hasMore: true, error: new Error('timeout') })
    expect(container).toHaveTextContent('could not be read further: timeout')
    expect(container).toHaveTextContent('Try again')
  })

  describe('with newer blocks than the index has', () => {
    const range = { block: 2090, timestamp: 1797531300, from: 2001, isComplete: true, finalBlock: 2030 }
    const items = [2080, 2020, 2000].map((block) => ({ ...received(`${block}`, 1797530000 + block), block }))
    const setWide = (isWide: boolean) => {
      window.matchMedia = jest.fn(() => ({ matches: isWide, addListener: jest.fn(), removeListener: jest.fn() })) as any
    }

    beforeEach(() => {
      lookAtHead.mockClear()
      stopHead.mockClear()
      setFreedomSource(undefined)
      setWide(true)
    })
    afterAll(() => {
      setFreedomSource(undefined)
      delete (window as any).matchMedia
    })

    it('reads them by itself, and marks those that are not final yet', () => {
      const { container, getAllByTestId, queryByText, unmount } = show(
        { items, head: { ...range, by: 'blocks' } },
        2100,
      )
      expect(lookAtHead).toHaveBeenCalledWith({ kind: 'all' })
      expect(getAllByTestId('not-final').map((row) => row.textContent)).toEqual([
        expect.stringMatching(/^Not final yet: block 2,080 \(Dec \d+, 2026, \d+:\d+ [AP]M \S+\)$/),
      ])
      expect(container).toHaveTextContent('This list goes up to block 2,090 (')
      expect(container).toHaveTextContent('only where this Safe logs it')
      expect(queryByText(/Load newest/)).toBeNull()
      expect(stopHead).not.toHaveBeenCalled()
      unmount()
      expect(stopHead).toHaveBeenCalled()
    })

    it.each<[string, () => void]>([
      ['a phone', () => setWide(false)],
      ['Freedom Browser', () => setFreedomSource({ connected: true, connect: async () => true })],
    ])('asks first on %s, and says how much it is', (_, prepare) => {
      prepare()
      const { container, getByText } = show({ items: items.slice(2) }, 2100)
      expect(lookAtHead.mock.calls).toEqual([[{ kind: 'index' }]])
      expect(container).toHaveTextContent('This list goes up to block 2,000 (')
      fireEvent.click(getByText('Load newest (about 12 MB)'))
      expect(lookAtHead).toHaveBeenLastCalledWith({ kind: 'all' })
    })

    it('says how far it is, what was not looked at, and what went wrong', () => {
      setWide(false)
      const head = { ...range, from: 2060, isComplete: false, by: 'blocks' } as const
      const { container } = show({ items, head, headLoading: { done: 31, total: 90 } }, 2100)
      expect(container).toHaveTextContent('Reading the newest blocks: 31 of 90…')
      expect(container).toHaveTextContent('only those from block 2,060')
      expect(container).not.toHaveTextContent('Load newest')
      expect(show({ items, headError: new Error('timeout') }, 2100).container).toHaveTextContent(
        'The newest blocks could not be read: timeout.',
      )
    })

    it('offers what could not be read, with all that this takes', () => {
      setWide(false)
      const byIndex = show({ items, head: { ...range, by: 'index', unread: [2080] } }, 2100)
      expect(byIndex.container).toHaveTextContent('could not be read, so more can be missing')
      expect(byIndex.container).toHaveTextContent('Load newest (about 12 MB)')
      byIndex.unmount()
      const unread = Array.from({ length: 20 }, (_, i) => 2060 + i)
      const byBlocks = show({ items, head: { ...range, by: 'blocks', unread } }, 2110)
      expect(byBlocks.container).toHaveTextContent('Load newest (about 5 MB)')
    })

    it('says what the index of the newest blocks leaves out, and needs no button then', () => {
      setWide(false)
      const { container } = show({ items, head: { ...range, by: 'index' } }, 2100)
      expect(container).toHaveTextContent('What reaches this Safe only through another contract is listed once it is')
      expect(container).not.toHaveTextContent('Load newest')
    })
  })
})
