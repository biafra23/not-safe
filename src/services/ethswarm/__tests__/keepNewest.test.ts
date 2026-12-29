import type { SwarmBase } from '../client'
import { DroppedError } from '../errors'
import { ASSETS_DELAY, keepNewest, _LIMITED_GAP, NEWEST_DELAY, RETRY_DELAY } from '../keepNewest'
import type { SwarmProvider } from '../provider'

/** Newer than the index, unless said otherwise */
const at = (block: number, lastBlock = 50) => ({ block, blockHash: `0x${block}`, lastBlock } as SwarmBase)

const setup = (isLimited = false) => {
  const provider = {
    base: at(100),
    assetsBase: at(100),
    goToNewest: jest.fn(async (toNewest: () => Promise<SwarmBase | undefined>) => {
      const base = await toNewest()
      if (base) provider.base = base
      return !!base
    }),
    stop: jest.fn(),
    lookForNewest: undefined as (() => void) | undefined,
    readAssetsAgain: jest.fn(async () => {
      provider.assetsBase = provider.base
      return true
    }),
  }
  const toNewest = jest.fn<Promise<SwarmBase | undefined>, []>()
  const seen = { onChange: jest.fn(), onNonce: jest.fn(), onAssets: jest.fn(), onDropped: jest.fn() }
  const abort = new AbortController()
  keepNewest({ toNewest }, provider as unknown as SwarmProvider, { ...seen, isLimited }, abort.signal)
  return { provider, toNewest, ...seen, abort }
}

/** Also lets the promises in between go on */
const wait = async (ms: number) => {
  jest.advanceTimersByTime(ms)
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

const setHidden = (isHidden: boolean) => {
  jest.spyOn(document, 'hidden', 'get').mockReturnValue(isHidden)
  document.dispatchEvent(new Event('visibilitychange'))
}

describe('keepNewest', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })
  afterEach(() => {
    jest.restoreAllMocks()
    jest.useRealTimers()
  })

  it.each([false, true])('looks at once when asked to, one at a time (limited: %s)', async (isLimited) => {
    const { provider, toNewest, abort } = setup(isLimited)
    const gap = isLimited ? _LIMITED_GAP : RETRY_DELAY
    let end = () => {}
    toNewest.mockImplementation(() => new Promise((resolve) => (end = () => resolve(at(105)))))
    provider.lookForNewest?.()
    provider.lookForNewest?.()
    expect(toNewest).toHaveBeenCalledTimes(1)
    end()
    await wait(0)
    await wait(gap - 1)
    provider.lookForNewest?.()
    expect(toNewest).toHaveBeenCalledTimes(1)
    await wait(1)
    provider.lookForNewest?.()
    expect(toNewest).toHaveBeenCalledTimes(2)
    end()
    await wait(0)
    await wait(isLimited ? ASSETS_DELAY : NEWEST_DELAY)
    // The planned one is in place of the earlier, not beside it
    expect(toNewest).toHaveBeenCalledTimes(3)
    abort.abort()
    end()
    await wait(RETRY_DELAY)
    provider.lookForNewest?.()
    expect(toNewest).toHaveBeenCalledTimes(3)
  })

  it('reads the Safe every minute and its tokens every fifth', async () => {
    const { provider, toNewest, onChange, onNonce, onAssets, abort } = setup()
    let block = 100
    toNewest.mockImplementation(async () => at((block += 5)))
    for (let minute = 1; minute <= 5; minute++) await wait(NEWEST_DELAY)
    expect(provider.goToNewest).toHaveBeenCalledTimes(5)
    expect(provider.readAssetsAgain).toHaveBeenCalledTimes(1)
    expect(onAssets).toHaveBeenCalledTimes(1)
    expect(onNonce).toHaveBeenCalledTimes(4)
    expect(onChange.mock.calls[0]).toEqual([at(105), at(100)])
    expect(onChange.mock.lastCall).toEqual([at(125), at(125)])

    abort.abort()
    await wait(ASSETS_DELAY)
    expect(toNewest).toHaveBeenCalledTimes(5)
    expect(provider.stop).toHaveBeenCalledTimes(1)
  })

  it('reads nothing again at the same block, and says when the history goes on', async () => {
    const { provider, toNewest, onChange, onAssets } = setup()
    toNewest.mockResolvedValue(at(100, 60))
    await wait(NEWEST_DELAY)
    expect(onChange).toHaveBeenCalledWith(at(100, 60), at(100))
    expect(onAssets).toHaveBeenCalledTimes(1)
    await wait(ASSETS_DELAY)
    expect(onAssets).toHaveBeenCalledTimes(1)
    expect(provider.readAssetsAgain).not.toHaveBeenCalled()
  })

  it('reads the tokens at once when it goes from a final block to a newer one', async () => {
    const { provider, toNewest } = setup()
    provider.assetsBase = at(40)
    toNewest.mockResolvedValue(at(105))
    await wait(NEWEST_DELAY)
    expect(provider.readAssetsAgain).toHaveBeenCalledTimes(1)
  })

  it('soon tries again after a failure, and stays where it was', async () => {
    const { provider, toNewest, onChange } = setup()
    toNewest.mockRejectedValueOnce(new Error('timeout')).mockResolvedValue(at(105))
    provider.goToNewest.mockResolvedValueOnce(false)
    await wait(NEWEST_DELAY)
    await wait(RETRY_DELAY)
    expect(onChange).not.toHaveBeenCalled()
    await wait(RETRY_DELAY)
    expect(onChange).toHaveBeenCalledWith(at(105), at(100))
  })

  it('stops where the chain dropped the block', async () => {
    const { toNewest, onDropped } = setup()
    toNewest.mockRejectedValue(new DroppedError())
    await wait(NEWEST_DELAY)
    await wait(NEWEST_DELAY)
    expect(onDropped).toHaveBeenCalledTimes(1)
    expect(toNewest).toHaveBeenCalledTimes(1)
  })

  it('waits while the page is in the background, and then reads at once', async () => {
    const { toNewest } = setup()
    toNewest.mockResolvedValue(at(105))
    setHidden(true)
    await wait(10 * NEWEST_DELAY)
    expect(toNewest).not.toHaveBeenCalled()
    setHidden(false)
    await wait(0)
    expect(toNewest).toHaveBeenCalledTimes(1)
  })

  it('reads less often from a node that sets a limit', async () => {
    const { provider, toNewest } = setup(true)
    toNewest.mockResolvedValue(at(105))
    await wait(NEWEST_DELAY)
    expect(toNewest).not.toHaveBeenCalled()
    toNewest.mockRejectedValueOnce(new Error('timeout'))
    await wait(ASSETS_DELAY)
    await wait(RETRY_DELAY)
    expect(toNewest).toHaveBeenCalledTimes(1)
    // What waits fails with the first try, as the next is far off
    expect(provider.goToNewest).toHaveBeenCalledWith(toNewest, 1)
  })
})
