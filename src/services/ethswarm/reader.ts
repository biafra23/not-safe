import type {
  EnsLookup,
  NameAddress,
  NewestAccount,
  SwarmConnection,
  SwarmBase,
  SwarmHistorySource,
  SwarmOwnerSource,
} from './client'
import { ClosedError } from './errors'

/** The JSON-RPC codes public/ethswarm/src/rpc.mjs answers with that say something about the request itself */
/** The only one that is the called contract's own answer */
export const REVERTED = 3
/** The contract halted, or the EVM could not run it: the two cannot be told apart */
const HALTED = -32000
const UNSUPPORTED = -32601
const INVALID_PARAMS = -32602
/** The request needs more reads than one may make: at a fixed block it always will */
export const OVER_LIMIT = -32005
/** A call that ends like this will do so again at the same block. Except for a revert, that says nothing about the answer */
export const FINAL_FOR_CALL = [REVERTED, HALTED, OVER_LIMIT]
const PERMANENT = [REVERTED, UNSUPPORTED, INVALID_PARAMS, OVER_LIMIT]

/** Waits before a failed read is tried again, in ms: much of the app reads once, so a dropped request must not count */
export const RETRY_DELAYS = [1_000, 4_000]
/**
 * How long a call that halted is not run again, as it costs much and most end the same way. Not for good: the cause can
 * be a read that went wrong
 */
export const HALTED_DELAY = 5 * 60_000

/** The name of the error where a lookup went through and gives no address that can be verified */
export const NO_ANSWER = 'NoAnswer'
/** The worker's names for a lookup that needs too many reads, and for a contract that breaks down, and the client's */
const PERMANENT_LOOKUP_ERRORS = ['OverBudget', 'EvmError', NO_ANSWER]

/** ENS lookups at a time: each takes dozens of reads, and a list of addresses must not hold up the rest */
const MAX_LOOKUPS = 2
/** Of one for the address of a name, in ms. After that another one is started beside it, as it can be stuck */
const MAX_SHARED_TIME = 30_000

/** The first names wait until no state was read for two such steps, but not longer than `longest` after the start */
export const NAMES_WAIT = { step: 150, longest: 15_000 }

export class SwarmReadError extends Error {
  constructor(message: string, readonly code: number, readonly data?: unknown) {
    super(message)
    this.name = 'SwarmReadError'
  }
}

const retry = async <T>(read: () => Promise<T>, notRetried = PERMANENT, attempt = 0): Promise<T> => {
  try {
    return await read()
  } catch (e) {
    const { code } = e as SwarmReadError
    if (attempt >= RETRY_DELAYS.length || [...PERMANENT, ...notRetried].includes(code) || e instanceof ClosedError)
      throw e
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS[attempt]))
    return retry(read, notRetried, attempt + 1)
  }
}

/** The first answer, or the error of the last one if there is none */
const firstOf = <T>(before: Promise<T>, last: Promise<T>): Promise<T> =>
  Promise.race([before.catch(() => last), last.catch(() => before.catch(() => last))])

type Source = Pick<SwarmConnection, 'base' | 'rpc' | 'newestAccount' | 'ens'> &
  Partial<Pick<SwarmConnection, 'history' | 'owners' | 'blockTime' | 'snapshotCall' | 'ensAddress'>>

/**
 * `isNeeded`: what the app shows of the Safe may depend on it, so where the node does not have it at a newer block, all
 * state has to come from the older one instead
 */
export type SwarmRequest = { method: string; params?: unknown[]; mayExceed?: boolean; isNeeded?: boolean }

/** The worker's names for a record of the state that the node lacks, or that does not match the verified block */
const STATE_MISSING = ['Missing', 'NoStorage', 'VerifyError']
const STATE_METHODS = ['eth_call', 'eth_getBalance', 'eth_getCode', 'eth_getStorageAt', 'eth_getTransactionCount']
const BALANCE_OF = '0x70a08231'

type Failure = { method: string; message: string }
type OnFailure = (key: string, failure: Failure | undefined) => void
/** Called for each needed read that the node lacks at a newer block than the snapshot's */
type OnStateMissing = (failure: Failure) => void

/** `value`: the answer, where there is one yet */
type IsWanted = (method: string, params: unknown[], value?: unknown) => boolean

/** These can depend on the state block too, by a tag such as `latest` */
const FOLLOWING_METHODS = ['eth_blockNumber', 'eth_getBlockByNumber', 'eth_getLogs']
const isNumber = (value: unknown) => typeof value === 'string' && value.startsWith('0x')
const isOfFixedBlocks = ([asked]: unknown[]): boolean => {
  const { fromBlock, toBlock } = (asked ?? {}) as { fromBlock?: unknown; toBlock?: unknown }
  return isNumber(asked) || (isNumber(fromBlock) && isNumber(toBlock))
}

/**
 * Ethereum mainnet from Swarm behind an EIP-1193 `request`. It and `client.ts` depend on no library, so that they
 * can be used outside of this app; `provider.ts` adapts them to ethers 5.
 *
 * An answer is kept, as the app polls all it shows every 15 seconds. `readAgain` takes some of them to a newer block,
 * all at once. A read that failed for want of data is asked again.
 */
export class SwarmReader {
  /** The block the state is read at, and where the history starts and ends */
  base: SwarmBase
  /** Those with answers of their own, for as long as anyone uses them */
  private others: WeakRef<SwarmReader>[] = []
  private readonly newest = new Map<string, Promise<NewestAccount | undefined>>()
  private readonly lastFinal = new Map<string, NewestAccount>()
  private readonly names = new Map<string, Promise<string | undefined>>()
  private readonly answers = new Map<string, Promise<unknown>>()
  /** The values of those that were answered */
  private readonly known = new Map<string, unknown>()
  private readonly trials = new Map<string, Promise<string>>()
  private readonly absences = new Map<string, Promise<boolean>>()
  /** Of kept answers that are failures: whoever asks again has to hear of them again */
  private readonly failures = new Map<string, Failure>()

  /** `maxAnswers`: how many answers are kept, for a caller that may ask for anything */
  constructor(
    private readonly source: Source,
    onFailure?: OnFailure,
    private readonly maxAnswers = Infinity,
    private readonly onStateMissing?: OnStateMissing,
  ) {
    this.base = source.base
    this.onFailure =
      onFailure &&
      ((key, failure) => {
        if (failure) this.reported.set(key, this.base)
        else this.reported.delete(key)
        onFailure(key, failure)
      })
  }

  private readonly onFailure?: OnFailure
  /** The failures that `onFailure` was told of, also where no answer is kept */
  private readonly reported = new Map<string, SwarmBase>()

  get owners(): SwarmOwnerSource | undefined {
    return this.source.owners
  }

  get history(): SwarmHistorySource | undefined {
    return this.source.history
  }

  /** Of the block's header, in seconds. That it cannot be read is no failure to report: only a text lacks it */
  async blockTime(block: number): Promise<number> {
    if (!this.source.blockTime) throw new Error('no block headers')
    return this.source.blockTime(block)
  }

  /**
   * A call that may well fail, of a contract that anyone could have written: its failure is the caller's to handle and
   * is not reported. It is tried once. A failure that stays the same is kept apart from the answers that
   * `request` shares, so that it still reports that
   */
  tryCall(to: string, data: string): Promise<string> {
    // One key for an address however it is written
    const params = [{ to: to.toLowerCase(), data }, 'latest']
    const key = JSON.stringify(['eth_call', params])
    const known = this.answers.get(key) ?? this.trials.get(key)
    if (known) return known as Promise<string>

    const read = async () => {
      const answer = await this.source.rpc('eth_call', params)
      if ('error' in answer) throw new SwarmReadError(answer.error.message, answer.error.code, answer.error.data)
      return answer.result as string
    }
    const trial = read()
    this.trials.set(key, trial)
    // Unless it was asked again at a newer block meanwhile
    const isCurrent = () => this.trials.get(key) === trial
    trial.then(
      () => isCurrent() && this.keep(key, trial),
      (error) => isCurrent() && !FINAL_FOR_CALL.includes(error?.code) && this.trials.delete(key),
    )
    return trial
  }

  /** Another reader over the same connection, which shares no answers with this one and reports no failures */
  separate(maxAnswers: number): SwarmReader {
    const other = new SwarmReader(this.source, undefined, maxAnswers)
    other.base = this.base
    this.others.push(new WeakRef(other))
    return other
  }

  /**
   * Asks again for the kept answers that `isWanted` names, now that the state is read at a newer block. They take the
   * place of the older ones all at once, together with what `onChange` does, so that nobody gets some of one block and
   * some of another. An answer that cannot be read again stays, and then so do all others, unless `isEachAlone`: then
   * those are replaced that can be. Gives how many were read, and the keys of those that stay.
   */
  async readAgain(isWanted: IsWanted, onChange: () => void, isEachAlone = false) {
    const answers = await Promise.all(
      // What waits is asked once this is done, and nobody was told of an answer to it
      this.getKeys((...asked) => isWanted(...asked) && !this.held?.waiting.has(JSON.stringify(asked.slice(0, 2)))).map(
        async (key) => {
          const [method, params] = JSON.parse(key)
          const answer = this.ask(method, params, FINAL_FOR_CALL)
          // That a contract does not answer is an answer too, if it stays so
          const state = await answer.then(
            () => 'read',
            (error) => ([...FINAL_FOR_CALL, ...PERMANENT].includes(error?.code) ? 'final' : 'failed'),
          )
          return { key, answer, state }
        },
      ),
    )
    // Where there was no answer yet, whoever waits for one has to hear of the failure
    const kept = answers.filter(({ key, state }) => state === 'failed' && this.known.has(key)).map(({ key }) => key)
    const count = { read: answers.filter(({ state }) => state !== 'failed').length, kept }
    if (kept.length && !isEachAlone) return count

    for (const { key, answer, state } of answers) {
      if (kept.includes(key)) continue
      const isTrial = !this.answers.has(key)
      this.drop(key)
      if (state === 'final' && isTrial) this.trials.set(key, answer as Promise<string>)
      if (state === 'read') this.keep(key, answer)
    }
    onChange()
    // Also what failed at the block before, with no answer to keep, and is not asked for any more
    this.clearFailures((method, params) => {
      const key = JSON.stringify([method, params])
      return isWanted(method, params) && !this.answers.has(key) && this.reported.get(key) !== this.base
    })
    return count
  }

  private keep(key: string, answer: Promise<unknown>) {
    this.answers.set(key, answer)
    answer.then((value) => this.answers.get(key) === answer && this.known.set(key, value))
    this.onFailure?.(key, undefined)
  }

  private getKeys(isWanted: IsWanted): string[] {
    return [...new Set([...this.answers.keys(), ...this.trials.keys()])].filter((key) => {
      const [method, params] = JSON.parse(key)
      return isWanted(method, params, this.known.get(key))
    })
  }

  private drop(key: string) {
    if (this.reported.has(key)) this.onFailure?.(key, undefined)
    this.answers.delete(key)
    this.trials.delete(key)
    this.failures.delete(key)
    this.known.delete(key)
  }

  /** Forgets the answers that `isUnwanted` names, so that whoever asks next gets those of the state block */
  forget(isUnwanted: IsWanted) {
    this.getKeys(isUnwanted).forEach((key) => this.drop(key))
    this.clearFailures(isUnwanted)
  }

  private clearFailures(isUnwanted: IsWanted) {
    for (const key of [...this.reported.keys()]) {
      const asked = JSON.parse(key)
      // Names are not asked for by a method
      if (Array.isArray(asked) && isUnwanted(asked[0], asked[1])) this.drop(key)
    }
  }

  /** What is read from now on is of this block */
  moveTo(base: SwarmBase) {
    this.base = base
    // `latest` and the like
    this.forget((method, params) => FOLLOWING_METHODS.includes(method) && !isOfFixedBlocks(params))
    this.others = this.others.filter((ref) => ref.deref())
    this.others.forEach((ref) => {
      const other = ref.deref()
      other?.forget(() => true)
      other?.moveTo(base)
    })
  }

  private held?: {
    isHeld: IsWanted
    released: Promise<void>
    release: () => void
    fail: (error: Error) => void
    waiting: Set<string>
    failure?: { isOf: IsWanted; error: Error }
  }

  /**
   * Lets the reads that `isHeld` names, and that no answer is kept for, wait until `release`: the state block moves, and
   * what is known of them is still of the one before
   */
  hold(isHeld: IsWanted) {
    if (this.held) {
      this.held.failure = undefined
      return
    }
    let release = () => {}
    let fail = (_: Error) => {}
    const released = new Promise<void>((resolve, reject) => {
      release = resolve
      fail = reject
    })
    // Often nothing waits for it
    released.catch(() => {})
    this.held = { isHeld, released, release, fail, waiting: new Set() }
  }

  /** What waits fails instead, and so does what `isOf` names until the next `hold`. Anything else waits for that */
  failHeld(error: Error, isOf: IsWanted) {
    const { held } = this
    if (!held) return
    this.held = undefined
    this.hold(held.isHeld)
    this.held = Object.assign(this.held!, { failure: { isOf, error } })
    held.fail(error)
  }

  release() {
    this.held?.release()
    this.held = undefined
  }

  /** `mayExceed`: the caller can do without the answer to a call that needs more reads than one may make */
  request({ method, params = [], mayExceed, isNeeded }: SwarmRequest): Promise<unknown> {
    const key = JSON.stringify([method, params])
    const known = this.answers.get(key)
    if (known) {
      const failure = this.failures.get(key)
      if (failure) this.onFailure?.(key, failure)
      // It may have been asked for before by one that could do without it
      if (isNeeded) known.catch((error) => this.checkState(method, error))
      return known
    }

    const isCurrent = () => this.answers.get(key) === answer
    const answer: Promise<unknown> = this.read(key, method, params, isCurrent, mayExceed)
    if (isNeeded) answer.catch((error) => this.checkState(method, error))
    this.answers.set(key, answer)
    if (this.answers.size > this.maxAnswers) this.drop(this.answers.keys().next().value as string)
    const forget = () => isCurrent() && this.answers.delete(key)
    answer.catch((error) => {
      if (PERMANENT.includes(error?.code)) return
      if (error?.code === HALTED) setTimeout(forget, HALTED_DELAY)
      else forget()
    })
    return answer
  }

  private checkState(method: string, { data, message }: SwarmReadError) {
    const name = (data as { name?: string } | undefined)?.name
    if (!this.base.snapshot || !STATE_METHODS.includes(method) || !name || !STATE_MISSING.includes(name)) return
    this.onStateMissing?.({ method, message })
  }

  /**
   * Whether the owner had none of the token at the older block, asked only where the state is from a newer one. A
   * balance there takes over a hundred reads, so it is not worth them where nothing says that the owner got any since
   */
  async hadNone(token: string, owner: string): Promise<boolean> {
    const { snapshotCall } = this.source
    if (!this.base.snapshot || !snapshotCall) return false
    const data = `${BALANCE_OF}${owner.slice(2).toLowerCase().padStart(64, '0')}`
    const key = `${token}:${owner}`.toLowerCase()
    let absence = this.absences.get(key)
    if (!absence) {
      absence = snapshotCall(token.toLowerCase(), data).then((balance) => !!balance && /^0x0{64}$/.test(balance))
      this.absences.set(key, absence)
      absence.catch(() => this.absences.delete(key))
    }
    // Where it cannot be read, the newer block has to tell
    return absence.catch(() => false)
  }

  /** Of a later block than any other state read, so never to be mixed with them unsaid. Read once, unless there was none near the head */
  newestAccount(address: string): Promise<NewestAccount | undefined> {
    const known = this.newest.get(address)
    if (known) return known

    const answer = this.readNewest(address)
    this.newest.set(address, answer)
    // The node may have a newer one later, or a read of it failed this time
    answer.then(
      (newest) => (!newest || newest.behind) && this.newest.delete(address),
      () => this.newest.delete(address),
    )
    return answer
  }

  /** A proven account of a final block stays when a later read fails, or finds none or an older one */
  private async readNewest(address: string): Promise<NewestAccount | undefined> {
    const last = this.lastFinal.get(address)
    const newest = await this.source.newestAccount(address).catch((error) => {
      if (!last) throw error
      return last
    })
    if (last && (!newest || newest.block < last.block)) return last
    if (newest?.isFinal) this.lastFinal.set(address, newest)
    return newest
  }

  /** Looked up once, a few at a time */
  ens(lookup: EnsLookup): Promise<string | undefined> {
    const key = JSON.stringify(lookup).toLowerCase()
    const known = this.names.get(key)
    if (known) return known

    const answer = this.lookUp(key, lookup)
    this.names.set(key, answer)
    answer.catch(() => this.names.delete(key))
    return answer
  }

  private readonly runningAddresses = new Map<string, { startedAt: number; answer: Promise<NameAddress> }>()

  /**
   * At the state block, and never one from before: it is what someone sends to. Only a lookup that is still under way is
   * shared. It does not wait for those of `ens`, as someone waits for it
   */
  ensAddress(name: string): Promise<NameAddress> {
    const { ensAddress } = this.source
    if (!ensAddress) return Promise.reject(new Error('not supported'))
    const running = this.runningAddresses.get(name)
    if (running && Date.now() - running.startedAt < MAX_SHARED_TIME) return running.answer

    const fresh = retry(async () => {
      try {
        return await ensAddress(name)
      } catch (e) {
        const { name: kind, message } = e as Error
        // At a fixed block it fails the same way every time
        throw PERMANENT_LOOKUP_ERRORS.includes(kind) ? new SwarmReadError(message, UNSUPPORTED) : e
      }
    })
    // The one before can be slow only, and nearly there
    const answer = (running ? firstOf(running.answer, fresh) : fresh).finally(
      () => this.runningAddresses.get(name)?.answer === answer && this.runningAddresses.delete(name),
    )
    this.runningAddresses.set(name, { startedAt: Date.now(), answer })
    return answer
  }

  private lookups = 0
  private readonly waiting: Array<() => void> = []

  private async lookUp(key: string, lookup: EnsLookup): Promise<string | undefined> {
    await (this.quiet ??= this.waitForState())

    // A lookup that ends hands its place on, so the count stays the same
    if (this.lookups < MAX_LOOKUPS) {
      this.lookups++
    } else {
      // The newest goes first: older ones may be of a page that was left
      await new Promise<void>((go) => this.waiting.unshift(go))
    }

    try {
      const found = await retry(async () => {
        try {
          return await this.source.ens(lookup)
        } catch (e) {
          // At a fixed block it fails the same way every time, so it is as good as no name
          if (!PERMANENT_LOOKUP_ERRORS.includes((e as Error).name)) throw e
        }
      })
      this.onFailure?.(key, undefined)
      return found
    } catch (e) {
      if (!(e instanceof ClosedError)) this.onFailure?.(key, { method: 'ENS', message: (e as Error).message })
      throw e
    } finally {
      const next = this.waiting.shift()
      if (next) next()
      else this.lookups--
    }
  }

  private async read(
    key: string,
    method: string,
    params: unknown[],
    /** Not once it was asked again at a newer block: then its failure says nothing */
    isCurrent: () => boolean,
    mayExceed = false,
  ): Promise<unknown> {
    try {
      const { held } = this
      if (held?.isHeld(method, params)) {
        if (held.failure?.isOf(method, params)) throw held.failure.error
        held.waiting.add(key)
        await held.released
      }
      const result = await this.ask(method, params)
      if (isCurrent()) {
        this.failures.delete(key)
        this.known.set(key, result)
      }
      this.onFailure?.(key, undefined)
      return result
    } catch (e) {
      const { code, message } = e as SwarmReadError
      // A revert is the contract's answer, an unsupported method is no missing data, and logs past the limit
      // are asked for again in smaller ranges. A closed reader is replaced by another one
      const isExpected =
        e instanceof ClosedError ||
        code === REVERTED ||
        code === UNSUPPORTED ||
        (code === OVER_LIMIT && (mayExceed || method === 'eth_getLogs'))
      if (!isExpected && this.onFailure && isCurrent()) {
        if (PERMANENT.includes(code) || code === HALTED) this.failures.set(key, { method, message })
        this.onFailure(key, { method, message })
      }
      throw e
    }
  }

  /** `notRetried`: the codes of failures that count at once, beside those that never change */
  private async ask(method: string, params: unknown[], notRetried?: number[]): Promise<unknown> {
    this.asked++
    try {
      return await retry(async () => {
        const answer = await this.source.rpc(method, params)
        if ('error' in answer) {
          throw new SwarmReadError(answer.error.message, answer.error.code, answer.error.data)
        }
        return answer.result
      }, notRetried)
    } finally {
      this.asked--
      // A clock that nobody can set back, as names wait by it
      this.lastRead = performance.now()
    }
  }

  /** How many reads are under way that a page waits for. The search for tokens is none: it goes on for a minute */
  private asked = 0
  private lastRead = -Infinity
  private readonly start = performance.now()
  private quiet?: Promise<void>

  /** Names take as many reads as a Safe, so what it needs first goes first: until nothing was asked for a moment */
  private async waitForState() {
    const { step, longest } = NAMES_WAIT
    const end = this.start + longest
    const isQuiet = () => !this.asked && performance.now() - this.lastRead >= 2 * step
    // At first nothing was asked yet, which is no sign that nothing will be
    if (performance.now() < end) await new Promise((resolve) => setTimeout(resolve, 2 * step))
    while (performance.now() < end && !isQuiet()) await new Promise((resolve) => setTimeout(resolve, step))
  }
}
