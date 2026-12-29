import { act, cleanup, fireEvent, within, render, screen } from '@/tests/test-utils'
import * as useChainId from '@/hooks/useChainId'
import * as useNewestAccount from '@/hooks/useNewestAccount'
import * as useSafeAddress from '@/hooks/useSafeAddress'
import { setFreedomOnly, setFreedomSource, setHistoryRange, setSwarmStatus } from '@/services/ethswarm/status'
import * as status from '@/services/ethswarm/status'
import type { SwarmSources } from '@/services/ethswarm/catalog'
import { SWARM_GATEWAY } from '@/services/ethswarm'
import { formatTime } from '@/services/ethswarm/format'
import * as settings from '@/store/settingsSlice'
import SwarmBanner from '.'

const sources = { from: 'build', reason: 'this node does not have the catalog' } as const

const base = {
  block: 26573507,
  blockHash: '0x',
  timestamp: 1796588375,
  firstBlock: 26570380,
  lastBlock: 26573507,
  lastTimestamp: 1796588375,
}

describe('SwarmBanner', () => {
  beforeEach(() => {
    jest.spyOn(useChainId, 'default').mockReturnValue('1')
  })

  describe('on a phone', () => {
    const { matchMedia } = window
    beforeEach(() => {
      window.matchMedia = ((query: string) => ({
        ...{ matches: query.includes('max-width:599'), media: query },
        ...{ addListener: () => {}, removeListener: () => {} },
        ...{ addEventListener: () => {}, removeEventListener: () => {} },
      })) as unknown as typeof window.matchMedia
    })
    afterEach(() => {
      window.matchMedia = matchMedia
      jest.restoreAllMocks()
    })

    it('is short, with the rest on a tap', () => {
      setSwarmStatus({ state: 'ready', base: { ...base, isHead: true }, node: 'http://node', sources, failures: {} })
      render(<SwarmBanner />)
      const details = screen.getByTestId('swarm-banner-details')
      expect(details).not.toHaveAttribute('open')
      const summary = details.querySelector('summary')
      expect(summary).toHaveTextContent('Read-only, from Swarm: block 26,573,507')
      expect(summary).toHaveTextContent('not final yet')
      expect(summary).not.toHaveTextContent('http://node')
      expect(details).toHaveTextContent('Read-only, from Swarm through http://node')
    })

    it('says of which block the owners are where that is another one', () => {
      setSwarmStatus({ state: 'ready', base, node: 'http://node', sources, failures: {} })
      const newest = {
        block: 26686776,
        timestamp: base.timestamp,
        balance: BigInt(1),
        isFinal: true,
        isUnchanged: true,
      }
      jest.spyOn(useNewestAccount, 'default').mockReturnValue({ base, newest: { ...newest, behind: 2400 } })
      render(<SwarmBanner />)
      const summary = screen.getByTestId('swarm-banner-details').querySelector('summary')
      expect(summary).toHaveTextContent('setup and nonce of the Safe of block 26,686,776')
      expect(summary).toHaveTextContent('40 minutes behind Ethereum')
      expect(summary).toHaveTextContent('token balances of block 26,573,507')
    })
  })

  it('shows the state block and the start of the history', () => {
    setSwarmStatus({ state: 'ready', base, node: 'http://node', sources, failures: {} })
    const { container } = render(<SwarmBanner />)

    expect(container).toHaveTextContent('block 26,573,507')
    expect(screen.queryByTestId('swarm-banner-details')).not.toBeInTheDocument()
    // Where it starts depends on the node, and is known a little later
    expect(container).toHaveTextContent('The transaction history goes up to block')
    expect(container).not.toHaveTextContent('failed')
  })

  it('says why all state is of the older block, and tries again', () => {
    const retry = jest.spyOn(status, 'retrySwarm')
    const show = (more: object) => {
      setSwarmStatus({ state: 'ready', base: { ...base, ...more }, node: 'http://node', sources, failures: {} })
      return render(<SwarmBanner />)
    }
    expect(show({ snapshot: { block: 1, timestamp: 1 } }).queryByTestId('snapshot-notice')).toBeNull()
    cleanup()
    const { getByTestId, getByText } = show({ snapshotReason: 'it is missing' })
    expect(getByTestId('snapshot-notice')).toHaveTextContent(/but the history is from Dec \d+, 2026.*: it is missing\./)
    fireEvent.click(getByText('Try again'))
    expect(retry).toHaveBeenCalled()
  })

  it('says where the app found the data, and why not in the catalog', () => {
    const show = (value: SwarmSources) => {
      setSwarmStatus({ state: 'ready', base, node: 'http://node', sources: value, failures: {} })
      return render(<SwarmBanner />).container
    }
    expect(show(sources)).toHaveTextContent(
      'built into this copy of the app, not from the eth2swarm catalog: this node',
    )
    const update = {
      from: 'catalog',
      index: 7,
      updated: base.lastTimestamp,
      stale: null,
      newer: [] as string[],
    } as const
    const container = show(update)
    expect(container).toHaveTextContent(/from the eth2swarm catalog: update 7 of Dec \d+, 2026, \d+:\d+ [AP]M/)
    expect(container).not.toHaveTextContent('open a newer copy')
    expect(show({ ...update, newer: ['state1'] })).toHaveTextContent('newer data (state1) that this copy')
    expect(show({ ...update, stale: base.lastTimestamp })).toHaveTextContent(
      /could not be read again now: the app uses the copy it read on Dec/,
    )
  })

  it('offers the public gateway where the node has no catalog, but not on the gateway itself', () => {
    const setNode = jest.spyOn(settings, 'setSwarmNode')
    const missing = { ...sources, isMissing: true }
    setSwarmStatus({ state: 'ready', base, node: 'http://node', sources: missing, failures: {} })
    const { container, getByText } = render(<SwarmBanner />)
    expect(container).toHaveTextContent('It sees which Safe you look at, and is saved in the settings. Use the public')
    fireEvent.click(getByText('Use the public gateway'))
    expect(setNode).toHaveBeenCalledWith(SWARM_GATEWAY)

    act(() => setSwarmStatus({ state: 'ready', base, node: `${SWARM_GATEWAY}/`, sources: missing, failures: {} }))
    cleanup()
    expect(render(<SwarmBanner />).queryByText('Use the public gateway')).toBeNull()

    // The node has the catalog, but it is of no use here: the gateway's is the same
    act(() => setSwarmStatus({ state: 'ready', base, node: 'http://node', sources, failures: {} }))
    cleanup()
    expect(render(<SwarmBanner />).queryByText('Use the public gateway')).toBeNull()
  })

  it('shows a later start of the history for the Safe that has one', () => {
    jest.spyOn(useSafeAddress, 'default').mockReturnValue('0x01')
    setSwarmStatus({ state: 'ready', base, node: 'http://node', sources, failures: {} })
    const range = { block: 26573000, timestamp: 1796582291 }
    setHistoryRange({ ...range, safeAddress: '0x01' })
    expect(render(<SwarmBanner />).container).toHaveTextContent('has all details from block 26,573,000 (')

    setHistoryRange({ ...range, safeAddress: '0x01', block: 26572000, timestamp: undefined })
    expect(render(<SwarmBanner />).container).toHaveTextContent('has all details from block 26,572,000 to block')

    setHistoryRange({ ...range, safeAddress: '0x02' })
    expect(render(<SwarmBanner />).container).toHaveTextContent('history goes up to block')
  })

  it('says that the owners are current only where the storage is proven unchanged', () => {
    const base2 = { ...base, block: 26651700 }
    setSwarmStatus({ state: 'ready', base: base2, node: 'http://node', sources, failures: {} })
    const newest = { block: 26686776, timestamp: base.timestamp, balance: BigInt(1), isFinal: false, isUnchanged: true }
    const spy = jest.spyOn(useNewestAccount, 'default').mockReturnValue({ base: base2, newest })
    const { container, unmount } = render(<SwarmBanner />)
    expect(container).toHaveTextContent('guard of this Safe are current as of block 26,686,776')
    expect(container).toHaveTextContent('unchanged since block 26,651,700')
    unmount()

    spy.mockReturnValue({ base: base2, newest: { ...newest, isFinal: true, behind: 40 * 60 } })
    const late = render(<SwarmBanner />)
    expect(late.container).toHaveTextContent('guard of this Safe are those of block 26,686,776')
    expect(late.container).toHaveTextContent('40 minutes behind Ethereum when read')
    expect(late.container).not.toHaveTextContent('current')
    late.unmount()

    for (const answer of [undefined, { base: base2 }, { base: base2, newest: { ...newest, isUnchanged: false } }]) {
      spy.mockReturnValue(answer)
      const { container, unmount } = render(<SwarmBanner />)
      expect(container).toHaveTextContent('mainnet at block 26,651,700')
      expect(container).not.toHaveTextContent('current')
      unmount()
    }
    spy.mockRestore()
  })

  it('shows failed reads', () => {
    const failure = { method: 'eth_call', message: 'chunk not found' }
    setSwarmStatus({ state: 'ready', base, node: 'http://node', sources, failures: { a: failure, b: failure } })
    const retry = jest.spyOn(status, 'retrySwarm')
    const { container } = render(<SwarmBanner />)

    expect(container).toHaveTextContent('2 reads from Swarm through http://node failed')
    retry.mockClear()
    fireEvent.click(within(screen.getByTestId('swarm-failures')).getByText('Try again'))
    expect(retry).toHaveBeenCalledTimes(1)
    expect(container).toHaveTextContent('eth_call: chunk not found')
  })

  it('offers a retry when no node has the state', () => {
    setSwarmStatus({ state: 'error', message: 'no node' })
    const { getByText, container } = render(<SwarmBanner />)

    expect(container).toHaveTextContent('no node')
    expect(getByText('Retry')).toBeInTheDocument()
  })

  describe('about the age of this copy', () => {
    const DAY = 24 * 60 * 60
    const show = (daysLeft: number) => {
      const expires = Math.floor(Date.now() / 1000) + daysLeft * DAY
      setSwarmStatus({ state: 'ready', base, node: 'http://node', sources, failures: {}, expires })
      return render(<SwarmBanner />)
    }

    it('says until when it works, and warns a week before', () => {
      const early = show(10)
      expect(early.container).toHaveTextContent('This copy of the app can check mainnet until')
      expect(early.queryByTestId('expiry-notice')).toBeNull()
      early.unmount()

      const late = show(6)
      expect(late.getByTestId('expiry-notice')).toHaveTextContent('Open a newer copy before')
      late.unmount()

      expect(show(-1).getByTestId('expiry-notice')).toHaveTextContent('has been too old')
    })

    it('says what helps when it is too old', () => {
      setSwarmStatus({ state: 'error', message: 'old', expired: 1_799_204_951 })
      const { container, queryByText } = render(<SwarmBanner />)
      expect(container).toHaveTextContent('it could until Jan 6, 2027')
      expect(container).toHaveTextContent('Open a newer copy')
      expect(queryByText('Retry')).toBeNull()
    })
  })

  describe('in Freedom Browser', () => {
    beforeEach(() => {
      Object.assign(window, { swarm: { isFreedomBrowser: true } })
      setSwarmStatus({ state: 'ready', base, node: 'http://node', sources, failures: {} })
    })

    afterEach(() => {
      delete (window as { swarm?: unknown }).swarm
      act(() => {
        setFreedomSource(undefined)
        setFreedomOnly(false)
      })
    })

    it('offers the own node when another one is read from, and the way back', () => {
      const { getByText, container } = render(<SwarmBanner />)
      expect(container).toHaveTextContent('through http://node')

      fireEvent.click(getByText('Use my own node'))
      fireEvent.click(getByText('Choose automatically'))
      expect(getByText('Use my own node')).toBeInTheDocument()
    })

    it.each([
      ['while it still connects', { state: 'connecting' }, 1],
      ['at the snapshot', { snapshotReason: 'x' }, 1],
      ['at a newer block', { snapshot: { block: 1, timestamp: 1 } }, 0],
      ['after the user refused', { snapshotReason: 'x' }, 0, false],
    ])('looks for newer state once the site is connected: %s', async (_, state, times, isAllowed = true) => {
      const retry = jest.spyOn(status, 'retrySwarm').mockReturnValue(undefined)
      retry.mockClear()
      // Clicked while it connected, whatever the state is when the user answers
      setSwarmStatus({ state: 'connecting' })
      const connect = jest.fn(async () => {
        if (!('state' in state))
          setSwarmStatus({
            ...{ state: 'ready', node: 'http://node', sources, failures: {} },
            base: { ...base, ...state },
          })
        return isAllowed
      })
      const { getByText } = render(<SwarmBanner />)
      act(() => setFreedomSource({ connected: false, connect }))
      await act(async () => void fireEvent.click(getByText('Connect')))
      expect(retry).toHaveBeenCalledTimes(times)
    })

    it('offers to connect the site, and leaves the limit to the line at the bottom', () => {
      const connect = jest.fn().mockResolvedValue(undefined)
      const { getByText, queryByText, queryByTestId } = render(<SwarmBanner />)

      act(() => setFreedomSource({ connected: false, connect }))
      expect(queryByText('Use my own node')).toBeNull()
      fireEvent.click(getByText('Connect'))
      expect(connect).toHaveBeenCalledTimes(1)

      act(() => setFreedomSource({ connected: true, connect }))
      expect(queryByTestId('freedom-notice')).toBeNull()

      act(() => setFreedomOnly(true))
      expect(queryByText('Connect')).toBeNull()
      expect(getByText('Choose automatically')).toBeInTheDocument()
    })
  })

  it('says how old the state is where nothing newer could be verified', () => {
    const show = (age: number) => {
      const timestamp = Date.now() / 1000 - age
      const snapshot = { block: 1, timestamp: 1 }
      setSwarmStatus({
        ...{ state: 'ready', node: 'http://node', sources, failures: {} },
        base: { ...base, timestamp, snapshot },
      })
      return render(<SwarmBanner />).queryByTestId('old-state-notice')
    }
    expect(show(600)).toBeNull()
    cleanup()
    expect(show(20 * 3600)).toHaveTextContent('20 hours old')
    cleanup()

    // On a page that stays open
    jest.useFakeTimers()
    expect(show(15 * 60 - 30)).toBeNull()
    act(() => void jest.advanceTimersByTime(61_000))
    expect(screen.getByTestId('old-state-notice')).toBeInTheDocument()
    jest.useRealTimers()
  })

  it('says nothing about Freedom Browser elsewhere', () => {
    setSwarmStatus({ state: 'ready', base, node: 'http://node', sources, failures: {} })
    expect(render(<SwarmBanner />).queryByTestId('freedom-notice')).toBeNull()
  })

  it('is not shown on other networks', () => {
    jest.spyOn(useChainId, 'default').mockReturnValue('100')
    const { queryByTestId } = render(<SwarmBanner />)
    expect(queryByTestId('swarm-banner')).toBeNull()
  })

  it('says of which blocks the Safe and its tokens are, and that the newest one is not final', () => {
    const now = { ...base, block: 23456789, timestamp: 1_700_000_000, blockHash: '0x2', isHead: true }
    const assetsBase = { ...now, block: 23456700, timestamp: 1_699_999_000, blockHash: '0x1' }
    setSwarmStatus({ state: 'ready', base: now, assetsBase, node: 'http://node', sources, failures: {} })
    const text = render(<SwarmBanner />).container.textContent
    expect(text).toContain(`Ethereum mainnet at block 23,456,789 (${formatTime(now.timestamp)}, not final yet)`)
    expect(text).toContain('The token balances are of block 23,456,700')
    cleanup()

    setSwarmStatus({ state: 'ready', base: now, assetsBase: now, node: 'http://node', sources, failures: {} })
    expect(render(<SwarmBanner />).container).not.toHaveTextContent('The token balances are of')
  })
})
