import { addBlockTimes, formatDuration, formatTime } from '../format'

describe('addBlockTimes', () => {
  const getTime = jest.fn(async (block: number) => {
    if (block === 26700000) throw new Error('not there')
    return block * 60
  })

  it('adds the time of every block in a message, or says that it is not known', async () => {
    const message = "no state at block 26700000: only block 26651700's is read, and 26651700 is not newer"
    const time = `26651700 (${formatTime(26651700 * 60)})`
    expect(await addBlockTimes(message, getTime)).toBe(
      `no state at block 26700000 (time not known): only block ${time}'s is read, and ${time} is not newer`,
    )
    expect(getTime).toHaveBeenCalledTimes(2)
  })

  it.each([
    'HTTP 500',
    'timeout after 26651700 ms',
    'block 0x26651700, 1.26651700 and 26651700.5',
    'more than 64 blocks',
  ])('leaves other messages alone: %s', async (message) => {
    expect(await addBlockTimes(message, getTime)).toBe(message)
  })

  it('does not hold a message back when the time does not arrive', async () => {
    jest.useFakeTimers()
    const text = addBlockTimes('block 26651700 is missing', () => new Promise(() => {}))
    await jest.advanceTimersByTimeAsync(3_000)
    expect(await text).toBe('block 26651700 (time not known) is missing')
    jest.useRealTimers()
  })

  it('names the time zone', () => {
    expect(formatTime(1_797_530_231)).toMatch(/^Dec 1[78], 2026, \d+:\d\d [AP]M \S+$/)
  })

  it.each([
    [6 * 60, '6 minutes'],
    [119 * 60, '119 minutes'],
    [135 * 60, '2 hours'],
    [23.6 * 3600, '24 hours'],
  ])('gives %d s as %s', (seconds, text) => {
    expect(formatDuration(seconds)).toBe(text)
  })
})
