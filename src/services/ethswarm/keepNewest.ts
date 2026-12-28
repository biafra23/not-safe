import type { SwarmBase, SwarmConnection } from './client'
import { DroppedError } from './errors'
import type { SwarmProvider } from './provider'

/** How often a newer block is looked for, in ms. Ethereum has one every 12 seconds, but each takes dozens of reads */
export const NEWEST_DELAY = 60_000
/** The same for what other contracts keep for the Safe, such as tokens: each of them takes as many as the Safe itself */
export const ASSETS_DELAY = 5 * 60_000
/** After a failure: what is asked of the Safe for the first time may wait for the next try */
export const RETRY_DELAY = 10_000

type Options = {
  /** All that is shown of the Safe itself is of `base` from now on, and its tokens are of `assetsBase` or newer */
  onChange: (base: SwarmBase, assetsBase: SwarmBase) => void
  /** Only the Safe itself was read again, its nonce included */
  onNonce: () => void
  /** The tokens were read again, or there are newer final blocks, which the history and the index of tokens go up to */
  onAssets: () => void
  /** What is shown was read at a block that is not part of the chain any more, and there is no other to go to */
  onDropped: () => void
  /** A node that limits how much is read: only as often as the tokens */
  isLimited?: boolean
}

/**
 * Takes all that is read to the newest block there is, again and again while the page is looked at, until aborted.
 * Gives a function that does so at once, and tells whether that worked
 */
export const keepNewest = (
  { toNewest }: Pick<SwarmConnection, 'toNewest'>,
  provider: SwarmProvider,
  { onChange, onNonce, onAssets, onDropped, isLimited }: Options,
  signal: AbortSignal,
): (() => Promise<boolean>) => {
  const delay = isLimited ? ASSETS_DELAY : NEWEST_DELAY
  let timer: ReturnType<typeof setTimeout> | undefined
  let assetsAt = Date.now() + ASSETS_DELAY

  /** False where it has to be tried again */
  const update = async (onMoved: (isMoved: boolean) => void): Promise<boolean> => {
    const { lastBlock, blockHash } = provider.base
    const isMoved = await provider.goToNewest(toNewest, isLimited ? 1 : undefined)
    if (!isMoved || signal.aborted) return isMoved
    const { base } = provider
    onChange(base, provider.assetsBase)
    onMoved(true)

    // From final blocks to newer ones at once, as the transfers in between would be counted beside them
    const isDue =
      (Date.now() >= assetsAt || provider.assetsBase.block <= provider.assetsBase.lastBlock) &&
      provider.assetsBase.blockHash !== base.blockHash
    const isRead = isDue && (await provider.readAssetsAgain())
    if (signal.aborted) return true
    if (isRead) {
      assetsAt = Date.now() + ASSETS_DELAY
      onChange(provider.base, provider.assetsBase)
    }
    if (isRead || base.lastBlock > lastBlock) onAssets()
    else if (base.blockHash !== blockHash) onNonce()
    return true
  }

  type Update = { isDone: Promise<boolean>; isMoved: Promise<boolean>; movedAt?: number }
  let running: Update | undefined
  /** One at a time, as two would both move the block that everything is read at */
  const updateOnce = (): Update => {
    if (running) return running
    let onMoved = (_: boolean) => {}
    const moved = new Promise<boolean>((resolve) => (onMoved = resolve))
    const isDone = update((isMoved) => {
      if (running && isMoved) running.movedAt = Date.now()
      onMoved(isMoved)
    }).finally(() => (running = undefined))
    // The Safe is at the newest block long before the balances of all tokens are
    const isMoved = Promise.race([moved, isDone])
    // Not everyone asks for this one, and `isDone` fails the same
    isMoved.catch(() => {})
    running = { isDone, isMoved }
    return running
  }

  const run = async () => {
    // Only one of the timer and the listener goes on
    clearTimeout(timer)
    document.removeEventListener('visibilitychange', run)
    // One in the background waits until it is looked at
    if (document.hidden) {
      document.addEventListener('visibilitychange', run, { once: true })
      return
    }
    let isDone = false
    try {
      isDone = await updateOnce().isDone
    } catch (e) {
      if (signal.aborted) return
      if (e instanceof DroppedError) return onDropped()
      // The block before stays, with its time, and the next try may do
    }
    if (!signal.aborted) timer = setTimeout(run, isDone ? delay : isLimited ? NEWEST_DELAY : RETRY_DELAY)
  }

  timer = setTimeout(run, delay)
  signal.addEventListener('abort', () => {
    clearTimeout(timer)
    provider.stop()
    document.removeEventListener('visibilitychange', run)
  })

  return async () => {
    // One that began before may have found the block before
    await running?.isMoved.catch(() => {})
    if (signal.aborted) return false
    if (running?.movedAt && Date.now() - running.movedAt < RETRY_DELAY) return true
    // It goes nowhere while the tokens are read, and by then there are newer blocks
    await running?.isDone.catch(() => {})
    if (signal.aborted) return false

    const { isDone, isMoved } = updateOnce()
    const retrySoon = () => {
      if (signal.aborted || running) return
      // What was asked of the Safe meanwhile waits for the next try
      clearTimeout(timer)
      timer = setTimeout(run, isLimited ? NEWEST_DELAY : RETRY_DELAY)
    }
    // The tokens may fail later, when nobody waits for them
    isDone.catch(() => {})
    try {
      const result = await isMoved
      if (!result) retrySoon()
      return result
    } catch (error) {
      if (error instanceof DroppedError && !signal.aborted) onDropped()
      else retrySoon()
      throw error
    }
  }
}
