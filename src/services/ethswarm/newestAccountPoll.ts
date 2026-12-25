import type { NewestAccount } from './client'
import type { SwarmProvider } from './provider'

/** Before a node without an account near the head is asked again, in ms. Twice as long each time it has no newer one, as it is a long search */
const RETRY_DELAY = 60_000
const MAX_RETRY_DELAY = 5 * 60_000

type Answer = { account?: NewestAccount }

/** Asks for the newest account of a Safe until it is near the head, once for all who show it and only while one does */
class NewestAccountPoll {
  private answer?: Answer
  private readonly listeners = new Set<() => void>()
  private timer?: ReturnType<typeof setTimeout>
  private isReading = false
  private highest = 0
  private delay = 0
  private nextAt = 0

  constructor(private readonly provider: SwarmProvider, private readonly safeAddress: string) {}

  /** Undefined until the first read has ended */
  readonly getAnswer = (): Answer | undefined => this.answer

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    if (this.listeners.size === 1) this.schedule()
    return () => {
      this.listeners.delete(listener)
      if (!this.listeners.size) this.stop()
    }
  }

  private stop() {
    clearTimeout(this.timer)
    document.removeEventListener('visibilitychange', this.ask)
  }

  private schedule() {
    this.stop()
    const isNear = this.answer?.account && !this.answer.account.behind
    if (this.isReading || isNear || !this.listeners.size) return
    this.timer = setTimeout(this.ask, Math.max(0, this.nextAt - Date.now()))
  }

  private readonly ask = async () => {
    // A page in the background waits until it is looked at, and then begins anew
    if (document.hidden && this.answer) {
      this.delay = 0
      document.addEventListener('visibilitychange', this.ask)
      return
    }
    this.stop()
    this.isReading = true
    const account = await this.provider.newestAccount(this.safeAddress).catch(() => undefined)
    this.isReading = false

    const block = account?.block ?? 0
    const isNewer = block > this.highest
    this.highest = Math.max(block, this.highest)
    this.delay = isNewer || !this.delay ? RETRY_DELAY : Math.min(this.delay * 2, MAX_RETRY_DELAY)
    this.nextAt = Date.now() + this.delay
    this.answer = { account }
    this.schedule()
    this.listeners.forEach((listener) => listener())
  }
}

const polls = new WeakMap<SwarmProvider, Map<string, NewestAccountPoll>>()

export const getNewestAccountPoll = (provider: SwarmProvider, safeAddress: string): NewestAccountPoll => {
  const ofProvider = polls.get(provider) ?? new Map<string, NewestAccountPoll>()
  polls.set(provider, ofProvider)
  const poll = ofProvider.get(safeAddress) ?? new NewestAccountPoll(provider, safeAddress)
  ofProvider.set(safeAddress, poll)
  return poll
}
