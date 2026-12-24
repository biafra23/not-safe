import { estimateBlockTime } from './blockTimes'

export const formatBlock = (block: number) => block.toLocaleString('en-US')

export const formatDay = (seconds: number) =>
  new Date(seconds * 1000).toLocaleDateString(undefined, { dateStyle: 'medium' })

/** In the time zone of the browser, and with its name */
export const formatTime = (seconds: number) =>
  new Date(seconds * 1000).toLocaleString(undefined, {
    ...{ year: 'numeric', month: 'short', day: 'numeric' },
    ...{ hour: 'numeric', minute: '2-digit', timeZoneName: 'short' },
  })

/** What stands behind a block number. `time` is null when it could not be found out */
export const formatBlockTime = (time: number | null, note?: string) =>
  `(${[time === null ? 'time not known' : formatTime(time), note].filter(Boolean).join(', ')})`

/** The time to show for a block that cannot be read, in seconds: since the Merge the closest full hour */
export const getShownEstimate = (block: number): { time: number; isToTheHour: boolean } => {
  const { time, isToTheHour } = estimateBlockTime(block)
  return { time: isToTheHour ? Math.round(time / 3600) * 3600 : time, isToTheHour }
}

/** About when a block was that cannot be read, no more exactly than that is known */
export const formatEstimatedTime = (block: number): string => {
  const { time, isToTheHour } = getShownEstimate(block)
  if (!isToTheHour) return `about ${formatDay(time)}`
  const options = { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', timeZoneName: 'short' } as const
  return `about ${new Date(time * 1000).toLocaleString(undefined, options)}`
}

/** Of minutes up to two hours, then of hours */
export const formatDuration = (seconds: number): string => {
  const minutes = Math.round(seconds / 60)
  return minutes < 120 ? `${minutes} minutes` : `${Math.round(minutes / 60)} hours`
}

/** How long a message waits for the times of its blocks, in ms */
const MAX_WAIT = 3_000
/** Of mainnet: no other number in a message that speaks of blocks is as large */
const BLOCK_NUMBER = /(^|[^\w.,])(\d{8})(?!\w|[.,]\d)/g

/**
 * A message, with the time of every block it names. The worker's messages have only the numbers. `getTime` reads it from
 * the block's verified header; the message does not depend on it.
 */
export const addBlockTimes = async (message: string, getTime: (block: number) => Promise<number>): Promise<string> => {
  const blocks = /block/i.test(message)
    ? [...new Set([...message.matchAll(BLOCK_NUMBER)].map((match) => match[2]))]
    : []
  if (!blocks.length) return message

  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), MAX_WAIT)))
  const read = async (block: string) => {
    const time = await Promise.race([getTime(Number(block)).catch(() => null), timeout])
    return [block, `${block} ${formatBlockTime(time)}`] as const
  }
  const texts = Object.fromEntries(await Promise.all(blocks.map(read)))
  clearTimeout(timer)
  return message.replace(BLOCK_NUMBER, (_, before, block) => before + texts[block])
}
