import type { SwarmBase } from './client'
import { OVER_LIMIT } from './reader'

/**
 * USD prices from what Ethereum itself holds, read through a SwarmReader: no price service is asked. Like `client.ts`
 * and `reader.ts` it depends on no library.
 *
 * Chainlink comes first. Its feeds log every price they publish, and logs are on Swarm up to the newest finalized
 * block, so these prices are hours newer than the state block. A token without a feed gets the average price of its
 * deepest Uniswap v3 pool, which is contract storage and so as old as the state block.
 */
export type TokenPrice = {
  usd: number
  source: 'Chainlink' | 'Uniswap'
  /** The block the price was read at, and when it was set, in seconds */
  block: number
  timestamp: number
  /** Uniswap only: the USD value of the WETH or USDC in the pool. Not more than this can be sold there */
  depth?: number
}

type Source = {
  base: SwarmBase
  request: (request: { method: string; params?: unknown[] }) => Promise<unknown>
}

export const ETH = '0x0000000000000000000000000000000000000000'
export const WETH = '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2'
export const USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'

/** Chainlink's Feed Registry, and its names for what is no token: ISO 4217's number for USD, and two placeholders */
const FEED_REGISTRY = '0x47fb2585d2c56fe188d0e6ec628a38b74fceeedf'
export const FEED_USD = '0x0000000000000000000000000000000000000348'
export const FEED_ETH = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'
export const FEED_BTC = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'

const UNISWAP_V3_FACTORY = '0x1f98431c8ad98523631ae4a59f267346ea31f984'
const POOL_FEES = [100, 500, 3000, 10000]

/** The first four bytes of each function's hash, checked in prices.test.ts */
export const SELECTORS = {
  'getFeed(address,address)': '0xd2edb6dd',
  'decimals(address,address)': '0x58e2d3a8',
  'latestRoundData(address,address)': '0xbcfd032d',
  'getPool(address,address,uint24)': '0x1698ee82',
  'balanceOf(address)': '0x70a08231',
  'observe(uint32[])': '0x883bdbfd',
}
export const ANSWER_UPDATED = '0x0559884fd3a460db3073b7fc896cc77986f16e378210ded43186175bf646fc5f'

/** Every feed publishes at least once a day. One that has not is abandoned, and its last price means nothing */
const MAX_FEED_AGE = 26 * 60 * 60
/** A little over a day of blocks */
const MAX_LOOK_BACK = 7_500
const FIRST_WINDOW = 160

/** Averaged over this time, in seconds, so that one trade does not set the price */
const AVERAGE_OVER = 30 * 60
/** Pools with less than this in USD say little about a price, and are cheap to make up */
export const MIN_DEPTH = 10_000

const REVERTED = 3

type Feed = { value: number; block: number; timestamp: number }

const word = (value: string | number) =>
  (typeof value === 'number' ? value.toString(16) : value.slice(2).toLowerCase()).padStart(64, '0')

/** The 32-byte word at `index` */
const wordAt = (data: string, index: number): bigint => {
  const hex = data.slice(2 + index * 64, 2 + (index + 1) * 64)
  if (hex.length !== 64) throw new Error('A contract answered with too little data')
  return BigInt(`0x${hex}`)
}

const signed = (value: bigint) => BigInt.asIntN(256, value)
const addressAt = (data: string) => `0x${wordAt(data, 0).toString(16).padStart(40, '0')}`
const hex = (value: number) => `0x${value.toString(16)}`

const older = (a: Feed, b: Feed) => (a.timestamp <= b.timestamp ? a : b)

export class SwarmPrices {
  private readonly known = new Map<string, Promise<unknown>>()

  constructor(private readonly source: Source) {}

  /** The price of one whole token, or undefined where neither Chainlink nor a deep enough pool has one */
  getPrice(token: string, decimals: number): Promise<TokenPrice | undefined> {
    const address = token.toLowerCase()
    return this.once(`price ${address} ${decimals}`, async () => {
      const isEther = address === ETH || address === WETH
      const price = await this.fromChainlink(isEther ? FEED_ETH : address)
      return price ?? (isEther ? undefined : this.fromUniswap(address, decimals))
    })
  }

  private async fromChainlink(asset: string): Promise<TokenPrice | undefined> {
    const inUsd = await this.newestAnswer(asset, FEED_USD)
    if (inUsd) return { usd: inUsd.value, source: 'Chainlink', block: inUsd.block, timestamp: inUsd.timestamp }

    for (const quote of [FEED_ETH, FEED_BTC]) {
      if (asset === quote) continue
      const inQuote = await this.newestAnswer(asset, quote)
      const quoteInUsd = inQuote && (await this.newestAnswer(quote, FEED_USD))
      if (quoteInUsd) {
        const { block, timestamp } = older(inQuote, quoteInUsd)
        return { usd: inQuote.value * quoteInUsd.value, source: 'Chainlink', block, timestamp }
      }
    }
  }

  /** What the feed answers at the state block, if there is one that is in use */
  private stateAnswer(asset: string, quote: string): Promise<(Feed & { decimals: number }) | undefined> {
    return this.once(`state ${asset} ${quote}`, async () => {
      const round = await this.call(FEED_REGISTRY, 'latestRoundData(address,address)', asset, quote)
      if (!round) return

      const answer = signed(wordAt(round, 1))
      const timestamp = Number(wordAt(round, 3))
      const { base } = this.source
      if (answer <= BigInt(0) || timestamp < base.timestamp - MAX_FEED_AGE) return

      const found = await this.call(FEED_REGISTRY, 'decimals(address,address)', asset, quote)
      if (!found) return
      const decimals = Number(wordAt(found, 0))
      return { value: Number(answer) / 10 ** decimals, block: base.block, timestamp, decimals }
    })
  }

  /** The newest price the feed logged, or else what it answers at the state block */
  private newestAnswer(asset: string, quote: string): Promise<Feed | undefined> {
    return this.once(`newest ${asset} ${quote}`, async () => {
      const state = await this.stateAnswer(asset, quote)
      if (!state) return

      const feed = await this.call(FEED_REGISTRY, 'getFeed(address,address)', asset, quote)
      if (!feed) return state
      try {
        return (await this.newestLogged(addressAt(feed), state.decimals)) ?? state
      } catch {
        // The reader has noted it as a failed read. The older price is still right for its date
        return state
      }
    })
  }

  /** Searches backwards in growing windows, as most feeds publish far more often than once a day */
  private async newestLogged(feed: string, decimals: number): Promise<Feed | undefined> {
    const { block, lastBlock } = this.source.base
    const firstBlock = Math.max(block + 1, lastBlock - MAX_LOOK_BACK)
    let toBlock = lastBlock
    let size = FIRST_WINDOW

    while (toBlock >= firstBlock) {
      const fromBlock = Math.max(firstBlock, toBlock - size + 1)
      let logs: Array<{ blockNumber: string; topics: string[]; data: string }>
      try {
        logs = (await this.source.request({
          method: 'eth_getLogs',
          params: [{ address: feed, fromBlock: hex(fromBlock), toBlock: hex(toBlock), topics: [ANSWER_UPDATED] }],
        })) as typeof logs
      } catch (e) {
        if ((e as { code?: unknown }).code !== OVER_LIMIT || fromBlock >= toBlock) throw e
        size = Math.ceil((toBlock - fromBlock + 1) / 2)
        continue
      }

      const newest = logs[logs.length - 1]
      if (newest) {
        const answer = signed(BigInt(newest.topics[1]))
        if (answer <= BigInt(0)) return
        return {
          value: Number(answer) / 10 ** decimals,
          block: Number(newest.blockNumber),
          timestamp: Number(wordAt(newest.data, 0)),
        }
      }
      toBlock = fromBlock - 1
      size *= 4
    }
  }

  private async fromUniswap(token: string, decimals: number): Promise<TokenPrice | undefined> {
    // All of the same block: today's ETH price would not fit the pool's older one
    const [ether, usdc] = await Promise.all([this.stateAnswer(FEED_ETH, FEED_USD), this.stateAnswer(USDC, FEED_USD)])
    const quotes = [
      { address: WETH, decimals: 18, usd: ether?.value ?? 0 },
      { address: USDC, decimals: 6, usd: usdc?.value ?? 0 },
    ]

    const pools = await Promise.all(
      quotes
        .filter((quote) => quote.usd > 0 && quote.address !== token)
        .flatMap((quote) =>
          POOL_FEES.map(async (fee) => {
            const found = await this.call(
              UNISWAP_V3_FACTORY,
              'getPool(address,address,uint24)',
              token,
              quote.address,
              fee,
            )
            const pool = found && addressAt(found)
            if (!pool || pool === ETH) return
            const held = await this.call(quote.address, 'balanceOf(address)', pool)
            if (!held) return
            return { pool, quote, depth: (Number(wordAt(held, 0)) / 10 ** quote.decimals) * quote.usd }
          }),
        ),
    )

    const deepest = pools
      .filter((pool): pool is NonNullable<typeof pool> => !!pool && pool.depth >= MIN_DEPTH)
      .sort((a, b) => b.depth - a.depth)[0]
    if (!deepest) return

    const { pool, quote, depth } = deepest
    // observe([AVERAGE_OVER, 0]). It reverts where the pool does not remember that far back
    const seen = await this.call(pool, 'observe(uint32[])', 32, 2, AVERAGE_OVER, 0)
    if (!seen) return

    // The answer is two arrays, of which the first one is [then, now]
    const start = Number(wordAt(seen, 0)) / 32
    const tick = Number(signed(wordAt(seen, start + 2)) - signed(wordAt(seen, start + 1))) / AVERAGE_OVER
    // The pool's price is that of the token with the lower address in units of the other
    const inQuote = 1.0001 ** (token < quote.address ? tick : -tick)
    const { block, timestamp } = this.source.base
    return { usd: inQuote * 10 ** (decimals - quote.decimals) * quote.usd, source: 'Uniswap', block, timestamp, depth }
  }

  /** Undefined when the contract reverts, which is its answer for something it does not have */
  private async call(
    to: string,
    signature: keyof typeof SELECTORS,
    ...args: Array<string | number>
  ): Promise<string | undefined> {
    const data = SELECTORS[signature] + args.map(word).join('')
    try {
      const result = (await this.source.request({ method: 'eth_call', params: [{ to, data }, 'latest'] })) as string
      return result === '0x' ? undefined : result
    } catch (e) {
      if ((e as { code?: unknown }).code !== REVERTED) throw e
    }
  }

  private once<T>(key: string, read: () => Promise<T>): Promise<T> {
    const known = this.known.get(key) as Promise<T> | undefined
    if (known) return known

    const answer = read()
    this.known.set(key, answer)
    answer.catch(() => this.known.delete(key))
    return answer
  }
}
