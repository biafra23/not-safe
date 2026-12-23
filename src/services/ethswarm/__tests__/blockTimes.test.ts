import { estimateBlockTime } from '../blockTimes'
import { formatEstimatedTime } from '../format'

const HOUR = 3600

describe('estimateBlockTime', () => {
  // Their times are from verified headers
  it.each([
    [25_941_843, '2026-09-09T19:15:35Z'],
    [26_000_000, '2026-09-17T21:49:23Z'],
    [26_129_409, '2026-10-05T23:18:47Z'],
    [26_200_000, '2026-10-15T19:26:11Z'],
    [26_276_700, '2026-10-26T11:56:23Z'],
    [26_499_840, '2026-11-26T14:01:59Z'],
    [26_570_380, '2026-12-06T09:52:23Z'],
    [26_689_530, '2026-12-23T00:29:00Z'],
  ])('is close to the time of block %i', (block, time) => {
    expect(Math.abs(estimateBlockTime(block).time - Date.parse(time) / 1000)).toBeLessThan(HOUR)
  })

  // Before the Merge blocks came at any pace, the slowest just before these two hard forks
  it.each([
    [4_375_000, '2017-10-17T12:00:00Z', 24],
    [12_965_000, '2021-08-05T12:33:42Z', 12],
    [15_537_394, '2022-09-15T06:42:59Z', 0.01],
  ])('is close to the time of block %i, before the Merge', (block, time, hours) => {
    expect(Math.abs(estimateBlockTime(block).time - Date.parse(time) / 1000)).toBeLessThan(hours * HOUR)
  })

  it('goes up from block to block, also past the last known one', () => {
    let last = 0
    for (let block = 0; block < 28_000_000; block += 24_999) {
      const { time } = estimateBlockTime(block)
      expect(time).toBeGreaterThan(last)
      last = time
    }
  })

  it('is shown no more exactly than it is known', () => {
    expect(formatEstimatedTime(25_914_378)).toMatch(/^about Sep [56], 2026, \d+ [AP]M \S+$/)
    expect(formatEstimatedTime(12_965_000)).toMatch(/^about Aug [456], 2021$/)
  })
})
