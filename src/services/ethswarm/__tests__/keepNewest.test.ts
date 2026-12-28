import type { SwarmBase } from '../client'
import { DroppedError } from '../errors'
import { ASSETS_DELAY, keepNewest, NEWEST_DELAY, RETRY_DELAY } from '../keepNewest'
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
    readAssetsAgain: jest.fn(async () => {
      provider.assetsBase = provider.base
      return true
    }),
  }
  const toNewest = jest.fn<Promise<SwarmBase | undefined>, []>()
  const seen = { onChange: jest.fn(), onNonce: jest.fn(), onAssets: jest.fn(), onDropped: jest.fn() }
  const abort = new AbortController()
  const updateNow = keepNewest({ toNewest }, provider as unknown as SwarmProvider, { ...seen, isLimited }, abort.signal)
  return { provider, toNewest, ...seen, abort, updateNow }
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

  it('goes on at once when asked to, one read at a time', async () => {
    const { toNewest, onChange, updateNow, abort } = setup()
    let answer = (_: SwarmBase) => {}
    toNewest.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
    toNewest.mockResolvedValueOnce(at(106)).mockResolvedValueOnce(undefined)
    await wait(NEWEST_DELAY)
    // One is on its way, and may have looked before the newest block was there
    const updated = updateNow()
    await wait(0)
    expect(toNewest).toHaveBeenCalledTimes(1)
    answer(at(105))
    await expect(updated).resolves.toBe(true)
    expect(onChange.mock.lastCall?.[0]).toEqual(at(106))
    await expect(updateNow()).resolves.toBe(false)
    abort.abort()
    await expect(updateNow()).resolves.toBe(false)
    expect(toNewest).toHaveBeenCalledTimes(3)
  })

  it('does not wait for the tokens when asked to', async () => {
    const { provider, toNewest, updateNow } = setup()
    let answer = (_: boolean) => {}
    provider.assetsBase = at(40)
    provider.readAssetsAgain.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
    toNewest.mockResolvedValue(at(105))
    await expect(updateNow()).resolves.toBe(true)
    // They are still being read, at the block that the Safe is at
    await expect(updateNow()).resolves.toBe(true)
    expect(toNewest).toHaveBeenCalledTimes(1)
    // Unless there must be newer ones by now: then it waits for the tokens, and goes there
    await wait(RETRY_DELAY)
    const updated = updateNow()
    await wait(0)
    expect(toNewest).toHaveBeenCalledTimes(1)
    answer(true)
    await expect(updated).resolves.toBe(true)
    expect(toNewest).toHaveBeenCalledTimes(2)
  })

  it('tries again soon after it failed when asked to', async () => {
    const { toNewest, updateNow } = setup()
    toNewest.mockRejectedValueOnce(new Error('timeout')).mockResolvedValue(at(105))
    await expect(updateNow()).rejects.toThrow('timeout')
    await wait(RETRY_DELAY)
    expect(toNewest).toHaveBeenCalledTimes(2)
    await wait(NEWEST_DELAY)
    expect(toNewest).toHaveBeenCalledTimes(3)
  })

  it('goes on only once after a failure in the background', async () => {
    const { toNewest, updateNow } = setup()
    let fail = (_: Error) => {}
    toNewest.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject))).mockResolvedValue(at(105))
    const updated = updateNow()
    setHidden(true)
    await wait(NEWEST_DELAY)
    fail(new Error('timeout'))
    await expect(updated).rejects.toThrow('timeout')
    setHidden(false)
    await wait(0)
    await wait(RETRY_DELAY)
    expect(toNewest).toHaveBeenCalledTimes(2)
  })

  it('says so when it finds the block dropped', async () => {
    const { toNewest, onDropped, updateNow } = setup()
    toNewest.mockRejectedValueOnce(new DroppedError())
    await expect(updateNow()).rejects.toThrow(DroppedError)
    expect(onDropped).toHaveBeenCalledTimes(1)
  })
})
