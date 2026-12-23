/**
 * eth2swarm's worker (public/ethswarm/, copied by scripts/update-ethswarm.mjs): a light client, readers that
 * check every record against it, and an EVM, all in the browser. It reads Ethereum mainnet from a Swarm node
 * and answers a small subset of JSON-RPC over what it verified. No RPC node is involved.
 */
import { getAnchorExpiry } from './anchor'
import { ClosedError, ExpiredError } from './errors'

const ASSETS = '/ethswarm'

/** The block every state read answers at, and the blocks the transaction history starts and ends at. */
export type SwarmBase = {
  block: number
  blockHash: string
  timestamp: number
  firstBlock: number
  /** Later than `block`: transactions are published as they are finalized */
  lastBlock: number
  lastTimestamp: number
}

/** An account at the newest block the node has it for */
export type NewestAccount = {
  block: number
  timestamp: number
  balance: bigint
  isFinal: boolean
  /** Proved: its storage and its code are the same as at the state block, so what was read of them there still holds */
  isUnchanged: boolean
}

export type SwarmNode = {
  kind: 'http' | 'freedom'
  url?: string
  why: string
  probe?: boolean
  /** Freedom Browser only: the user connected this site, so it may read more */
  connected?: boolean
}

export type RpcAnswer = { result: unknown } | { error: { code: number; message: string; data?: unknown } }

/** What to look up in ENS: the address of a name, or the primary name of an address */
export type EnsLookup = { name: string } | { address: string }

export type SwarmConnection = {
  base: SwarmBase
  /** The node the state is read from, as shown to the user */
  node: string
  rpc: (method: string, params: unknown[]) => Promise<RpcAnswer>
  /** Undefined when the node has nothing newer than the state block */
  newestAccount: (address: string) => Promise<NewestAccount | undefined>
  /** The address of a name, or the primary name of an address, which is checked to point back to it */
  ens: (lookup: EnsLookup) => Promise<string | undefined>
  close: () => void
  /** Until when a browser without a newer state can start from the block built into the app, in seconds */
  expires?: number
}

/** Freedom Browser's own node, which lets a site read only so much a minute, and more once the user connected it. */
export type FreedomSource = {
  connected: boolean
  /** Reads wait for the next minute's share */
  isWaiting: boolean
  /** Asks the user, in a prompt of Freedom Browser's own */
  connect: () => Promise<void>
}

export type SwarmOptions = {
  /** The URL of the only node to use */
  chosen?: string
  /** Use Freedom Browser's own node, and no other */
  freedomOnly?: boolean
  onFreedom?: (source: FreedomSource | undefined) => void
}

type NodeModule = {
  nodeCandidates: (options: { chosen: string | null; freedom: boolean; location: Location }) => SwarmNode[]
  parseNodeUrl: (text: string) => { url: string; error?: undefined } | { url?: undefined; error: string }
  mixedContent: (pageProtocol: string, nodeUrl: string) => string | null
  sharedOrigin: (location: Location) => boolean
}
type ConfigModule = { parseConfig: (text: string) => Record<string, unknown> }
type FreedomModule = {
  isFreedom: (swarm: unknown) => boolean
  serveFreedom: (worker: Worker, swarm: unknown) => () => void
  /** Null when Freedom does not say */
  freedomConnected: (swarm: unknown) => Promise<boolean | null>
  /** False when the user declined */
  connectFreedom: (swarm: unknown) => Promise<boolean>
}

// Served as they are: webpack must not bundle them, the worker loads its modules by URL.
const load = <T>(name: string): Promise<T> => import(/* webpackIgnore: true */ `${ASSETS}/src/${name}`)

/** Checks a node URL as typed. Resolves to the URL to keep, or throws an error that says what is wrong. */
export const checkNodeUrl = async (text: string): Promise<string> => {
  const { parseNodeUrl, mixedContent } = await load<NodeModule>('node.mjs')
  const parsed = parseNodeUrl(text)
  if (parsed.error !== undefined) throw new Error(parsed.error)
  const mixed = mixedContent(location.protocol, parsed.url)
  if (mixed) throw new Error(mixed)
  return parsed.url
}

const getFreedom = (): unknown => (window as { swarm?: unknown }).swarm

export const isFreedomBrowser = (): boolean =>
  typeof window !== 'undefined' &&
  (getFreedom() as { isFreedomBrowser?: unknown } | undefined)?.isFreedomBrowser === true

const HEALTH_TIMEOUT = 10_000

const isAlive = async (url: string): Promise<boolean> => {
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), HEALTH_TIMEOUT)
  try {
    return (await fetch(`${url}/health`, { signal: abort.signal })).ok
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

type BaseBlock = Omit<SwarmBase, 'lastBlock' | 'lastTimestamp'> & { noWholeBase?: boolean }

type AccountVersion = {
  block: number
  timestamp: number
  /** Null: there is no such account */
  account: { balance: bigint } | null
  /** Not finalized yet */
  head: boolean
  unchanged?: boolean
  /** The node does not hold this account */
  outside?: boolean
}

type EnsAnswer = {
  /** 'offchain': the name is kept by a web gateway (EIP-3668), which proves nothing here */
  status: string
  name?: string | null
  address?: string | null
}

type Reply = {
  type: string
  id: number
  ok: boolean
  value?: unknown
  error?: { name: string; message: string }
}

class WorkerCalls {
  readonly worker: Worker
  /** Why nothing is answered any more */
  dead?: Error
  private hasAnswered = false
  private nextId = 1
  private pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>()

  constructor() {
    this.worker = new Worker(`${ASSETS}/src/worker.mjs`, { type: 'module' })
    this.worker.addEventListener('message', ({ data }: MessageEvent<Reply>) => {
      if (data?.type !== 'reply') return
      this.hasAnswered = true
      const call = this.pending.get(data.id)
      this.pending.delete(data.id)
      if (data.ok) {
        call?.resolve(data.value)
      } else {
        call?.reject(Object.assign(new Error(data.error?.message), { name: data.error?.name }))
      }
    })
    // Before the first answer this means that a module did not load: nothing will ever be answered
    this.worker.addEventListener('error', (event) => {
      const error = new Error(`The Swarm reader failed: ${event.message || 'one of its modules did not load'}`)
      if (!this.hasAnswered) this.dead ??= error
      this.fail(error)
    })
  }

  call<T>(op: string, args: Record<string, unknown> = {}): Promise<T> {
    if (this.dead) return Promise.reject(this.dead)
    return new Promise((resolve, reject) => {
      const id = this.nextId++
      this.pending.set(id, { resolve, reject })
      this.worker.postMessage({ type: 'call', id, op, args })
    })
  }

  close() {
    this.worker.terminate()
    this.dead = new ClosedError()
    this.fail(this.dead)
  }

  private fail(error: Error) {
    this.pending.forEach(({ reject }) => reject(error))
    this.pending.clear()
  }
}

/**
 * Tells the worker how much it may read through Freedom Browser, and the page whether it has to wait. `stop` ends the
 * latter.
 */
const watchFreedom = async (
  calls: WorkerCalls,
  { freedomConnected, connectFreedom }: FreedomModule,
  swarm: unknown,
  signal: AbortSignal,
  onFreedom: NonNullable<SwarmOptions['onFreedom']>,
): Promise<{ connected: boolean; stop: () => void }> => {
  let connected = (await freedomConnected(swarm)) === true
  let timer: ReturnType<typeof setTimeout> | undefined
  let isStopped = false

  const show = (msLeft: number) => {
    clearTimeout(timer)
    if (signal.aborted || isStopped) return
    if (msLeft > 0) timer = setTimeout(show, msLeft, 0)
    onFreedom({ connected, isWaiting: msLeft > 0, connect })
  }

  const setConnected = async (value: boolean) => {
    connected = value
    const { msLeft } = await calls.call<{ msLeft: number }>('setFreedomBudget', { connected })
    show(msLeft)
  }

  const connect = async () => {
    if (await connectFreedom(swarm)) await setConnected(true)
  }

  const onBudget = async ({ data }: MessageEvent) => {
    if (data?.type !== 'event' || data.name !== 'budget') return
    show(data.msLeft)
    // The user can connect or disconnect the site in Freedom's own settings as well
    if (data.msLeft > 0) {
      const now = await freedomConnected(swarm)
      if (now !== null && !isStopped) setConnected(now).catch(() => {})
    }
  }
  calls.worker.addEventListener('message', onBudget)

  const stop = () => {
    isStopped = true
    clearTimeout(timer)
    calls.worker.removeEventListener('message', onBudget)
    onFreedom(undefined)
  }

  show(0)
  return { connected, stop }
}

/**
 * Starts the worker on the first node that has the whole state: the one the user chose, and only that one, or
 * else the node that served this page, Freedom Browser's node, or the public gateway, in this order.
 */
export const connectSwarm = async (
  { chosen, freedomOnly, onFreedom = () => {} }: SwarmOptions,
  signal: AbortSignal,
): Promise<SwarmConnection> => {
  const [nodes, { parseConfig }, freedom, configText] = await Promise.all([
    load<NodeModule>('node.mjs'),
    load<ConfigModule>('config.mjs'),
    load<FreedomModule>('freedom.mjs'),
    fetch(`${ASSETS}/config.json`).then((res) => {
      if (!res.ok) throw new Error(`The Swarm reader's configuration did not load: HTTP ${res.status}`)
      return res.text()
    }),
  ])
  if (signal.aborted) throw new ClosedError()
  const expires = getAnchorExpiry(JSON.parse(configText).anchor.period)

  const swarm = getFreedom()
  // The node that serves this page (`probe`) comes before Freedom Browser's own: a page opened from a node that
  // holds the state should read it there
  const candidates: SwarmNode[] = freedomOnly
    ? [{ kind: 'freedom', why: 'chosen by the user' }]
    : chosen
    ? [{ kind: 'http', url: chosen, why: 'chosen in the settings' }]
    : nodes
        .nodeCandidates({ chosen: null, freedom: freedom.isFreedom(swarm), location })
        .sort((a, b) => Number(!!b.probe) - Number(!!a.probe))

  const calls = new WorkerCalls()
  signal.addEventListener('abort', () => calls.close())
  let stopFreedom = () => {}

  const failures: string[] = []
  try {
    let started = false
    for (const node of candidates) {
      const name = node.kind === 'freedom' ? 'Freedom Browser' : node.url ?? ''
      try {
        if (node.probe && !(await isAlive(name))) throw new Error('it does not answer')
        if (node.kind === 'freedom') {
          // For as long as the worker runs: reads that wait in its queue are still made for this node after another
          // one was chosen, and each holds a place there until it is answered
          freedom.serveFreedom(calls.worker, swarm)
          const { connected, stop } = await watchFreedom(calls, freedom, swarm, signal, onFreedom)
          stopFreedom = stop
          Object.assign(node, { connected })
        }

        if (started) {
          await calls.call('setNode', { node })
        } else {
          await calls.call('init', { config: parseConfig(configText), node, shared: nodes.sharedOrigin(location) })
          started = true
        }

        const base = await calls.call<BaseBlock | null>('baseBlock')
        if (!base || base.noWholeBase) throw new Error('it does not hold the whole state of Ethereum mainnet')

        const last = await calls.call<{ block: number; timestamp: number }>('newestLogBlock')

        return {
          base: { ...base, lastBlock: last.block, lastTimestamp: last.timestamp },
          node: name,
          rpc: (method, params) => calls.call('rpc', { method, params }),
          newestAccount: async (address) => {
            const found = await calls.call<AccountVersion | null>('newestAccount', { address })
            if (!found || found.outside || found.block <= base.block) return
            const { block, timestamp, account, head, unchanged } = found
            return {
              block,
              timestamp,
              balance: account?.balance ?? BigInt(0),
              isFinal: !head,
              isUnchanged: unchanged === true,
            }
          },
          ens: async (lookup) => {
            const found = await calls.call<EnsAnswer | null>('name' in lookup ? 'ensAddress' : 'ensName', lookup)
            if (found?.status !== 'done') return
            return ('name' in lookup ? found.address : found.name) ?? undefined
          },
          close: () => calls.close(),
          expires,
        }
      } catch (e) {
        if (signal.aborted) throw e
        // Neither can another node help
        if ((e as Error).name === 'Stale') throw new ExpiredError(expires, (e as Error).message)
        if (calls.dead) throw calls.dead
        if (node.kind === 'freedom') stopFreedom()
        failures.push(`${name}: ${(e as Error).message}`)
      }
    }
  } catch (e) {
    stopFreedom()
    calls.close()
    throw e
  }

  calls.close()
  throw new Error(failures.join('; '))
}
