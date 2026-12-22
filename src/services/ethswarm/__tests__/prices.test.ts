import { BigNumber } from 'ethers'
import { Interface, id } from 'ethers/lib/utils'
import {
  ANSWER_UPDATED,
  ETH,
  FEED_BTC,
  FEED_ETH,
  FEED_USD,
  MIN_DEPTH,
  SELECTORS,
  SwarmPrices,
  USDC,
  WETH,
} from '../prices'
import { OVER_LIMIT } from '../reader'

const ONE = BigInt('1000000000000000000')
const DAY = 24 * 60 * 60
const base = {
  block: 100_000,
  blockHash: '0x',
  timestamp: 100 * DAY,
  firstBlock: 1,
  lastBlock: 140_000,
  lastTimestamp: 105 * DAY,
}
const TOKEN = '0x1111111111111111111111111111111111111111'
/** Higher than USDC's and WETH's, which turns the pool's price around */
const HIGH_TOKEN = '0xffffffffffffffffffffffffffffffffffffff11'
const FEEDS = '0x000000000000000000000000000000000000fee'
const POOL = '0x000000000000000000000000000000000000b001'

const abi = new Interface([
  'function getFeed(address,address) view returns (address)',
  'function decimals(address,address) view returns (uint8)',
  'function latestRoundData(address,address) view returns (uint80, int256, uint256, uint256, uint80)',
  'function getPool(address,address,uint24) view returns (address)',
  'function balanceOf(address) view returns (uint256)',
  'function quoteExactInputSingle(tuple(address, address, uint256, uint24, uint160)) returns (uint256, uint160, uint32, uint256)',
  'function observe(uint32[]) view returns (int56[], uint160[])',
])

type FeedData = { answer: number; at?: number; logs?: Array<{ block: number; answer: number; at: number }> }

const setup = ({
  feeds = {},
  pool,
  onLogs,
}: {
  feeds?: Record<string, FeedData>
  pool?: { quote: string; held: BigNumber; tick?: number; pays?: BigNumber; fees?: number[] }
  onLogs?: (from: number, to: number) => void
}) => {
  const names = Object.keys(feeds)
  const request = jest.fn(async ({ method, params = [] }: { method: string; params?: any[] }) => {
    if (method === 'eth_getLogs') {
      const [{ address, fromBlock, toBlock, topics }] = params
      expect(topics).toEqual([id('AnswerUpdated(int256,uint256,uint256)')])
      const [from, to] = [Number(fromBlock), Number(toBlock)]
      onLogs?.(from, to)
      return (feeds[names[Number(address.slice(-1))]].logs ?? [])
        .filter(({ block }) => block >= from && block <= to)
        .map(({ block, answer, at }) => ({
          blockNumber: `0x${block.toString(16)}`,
          topics: [
            ANSWER_UPDATED,
            BigNumber.from(Math.round(answer * 1e8))
              .toTwos(256)
              .toHexString(),
          ],
          data: abi.encodeFunctionResult('balanceOf', [at]),
        }))
    }

    const { name, args } = abi.parseTransaction({ data: params[0].data })
    const revert = () => Object.assign(new Error('execution reverted'), { code: 3 })
    const feed = `${args[0]} ${args[1]}`.toLowerCase()
    switch (name) {
      case 'getPool': {
        const isPool = pool && args[1].toLowerCase() === pool.quote && (pool.fees ?? [3000]).includes(args[2])
        return abi.encodeFunctionResult(name, [isPool ? POOL : ETH])
      }
      case 'balanceOf':
        return abi.encodeFunctionResult(name, [pool!.held])
      case 'quoteExactInputSingle':
        expect(args[0].slice(0, 3)).toEqual([expect.any(String), expect.any(String), BigNumber.from(ONE.toString())])
        if (!pool!.pays) throw Object.assign(new Error('too many reads'), { code: OVER_LIMIT })
        return abi.encodeFunctionResult(name, [pool!.pays, 0, 0, 0])
      case 'observe':
        if (pool!.tick === undefined) throw revert()
        expect(args[0]).toEqual([1800, 0])
        return abi.encodeFunctionResult(name, [
          [500, 500 + pool!.tick * 1800],
          [0, 0],
        ])
    }
    if (!feeds[feed]) throw revert()
    if (name === 'getFeed') return abi.encodeFunctionResult(name, [`${FEEDS}${names.indexOf(feed)}`])
    if (name === 'decimals') return abi.encodeFunctionResult(name, [8])
    const { answer, at = base.timestamp - 60 } = feeds[feed]
    return abi.encodeFunctionResult('latestRoundData', [1, Math.round(answer * 1e8), at, at, 1])
  })
  return { request, prices: new SwarmPrices({ base, request }) }
}

const usd = (asset: string) => `${asset} ${FEED_USD}`

describe('SwarmPrices', () => {
  it('uses the right selectors', () => {
    Object.entries(SELECTORS).forEach(([signature, selector]) => expect(id(signature).slice(0, 10)).toBe(selector))
    expect(ANSWER_UPDATED).toBe(id('AnswerUpdated(int256,uint256,uint256)'))
  })

  it('takes the newest price the feed logged, for ether and WETH alike', async () => {
    const logs = [
      { block: 139_990, answer: 1400, at: 104 * DAY },
      { block: 139_995, answer: 1500, at: 105 * DAY - 60 },
    ]
    const { prices } = setup({ feeds: { [usd(FEED_ETH)]: { answer: 1000, logs } } })

    const expected = { usd: 1500, source: 'Chainlink', block: 139_995, timestamp: 105 * DAY - 60 }
    expect(await prices.getPrice(ETH, 18, ONE)).toEqual(expected)
    expect(await prices.getPrice(WETH.toUpperCase().replace('0X', '0x'), 18, ONE)).toEqual(expected)
  })

  it('searches a day of blocks for a price, and no more', async () => {
    const ranges: number[][] = []
    const { prices } = setup({
      feeds: { [usd(TOKEN)]: { answer: 2, logs: [{ block: 120_000, answer: 3, at: 1 }] } },
      onLogs: (from, to) => ranges.push([from, to]),
    })

    // Too old to be found: the answer at the state block stands, with its own time
    expect(await prices.getPrice(TOKEN, 18, ONE)).toEqual({
      usd: 2,
      source: 'Chainlink',
      block: base.block,
      timestamp: base.timestamp - 60,
    })
    expect(ranges[0][1]).toBe(base.lastBlock)
    expect(ranges[ranges.length - 1][0]).toBe(base.lastBlock - 7_500)
    ranges.slice(1).forEach(([, to], i) => expect(to).toBe(ranges[i][0] - 1))
  })

  it('halves a range with too many logs', async () => {
    const { prices } = setup({
      feeds: { [usd(TOKEN)]: { answer: 2, logs: [{ block: 139_999, answer: 3, at: 5 }] } },
      onLogs: (from, to) => {
        if (to - from > 10) throw Object.assign(new Error('too many'), { code: OVER_LIMIT })
      },
    })

    expect(await prices.getPrice(TOKEN, 18, ONE)).toMatchObject({ usd: 3, block: 139_999 })
  })

  it('keeps the price at the state block when the logs cannot be read', async () => {
    const { prices } = setup({
      feeds: { [usd(TOKEN)]: { answer: 2 } },
      onLogs: () => {
        throw new Error('chunk not found')
      },
    })

    expect(await prices.getPrice(TOKEN, 18, ONE)).toMatchObject({ usd: 2, block: base.block })
  })

  it('multiplies a price in ETH or BTC, and gives the time of the older of the two', async () => {
    const { prices } = setup({
      feeds: {
        [usd(FEED_BTC)]: { answer: 50_000, logs: [{ block: 139_999, answer: 60_000, at: 105 * DAY }] },
        [`${TOKEN} ${FEED_BTC}`]: { answer: 0.5 },
      },
    })

    expect(await prices.getPrice(TOKEN, 8, ONE)).toEqual({
      usd: 30_000,
      source: 'Chainlink',
      block: base.block,
      timestamp: base.timestamp - 60,
    })
  })

  it.each([
    ['abandoned', { answer: 2, at: base.timestamp - 3 * DAY }],
    ['at zero', { answer: 0 }],
  ])('ignores a feed that is %s', async (_, feed) => {
    const { prices } = setup({ feeds: { [usd(TOKEN)]: feed } })

    expect(await prices.getPrice(TOKEN, 18, ONE)).toBeUndefined()
  })

  describe('from Uniswap', () => {
    const feeds = { [usd(FEED_ETH)]: { answer: 2000 }, [usd(USDC)]: { answer: 1 } }
    const ether = (n: number) => BigNumber.from(10).pow(18).mul(n)

    it('averages the pool of a token without a feed', async () => {
      const { prices } = setup({ feeds, pool: { quote: WETH, held: ether(100), tick: -6932, pays: ether(1).div(4) } })

      const price = await prices.getPrice(TOKEN, 18, ONE)
      expect(price).toMatchObject({ source: 'Uniswap', proceeds: 500, block: base.block, timestamp: base.timestamp })
      expect(price!.usd).toBeCloseTo(1000, 0)
    })

    it('minds which token of the pool comes first, and the decimals', async () => {
      // 1 token of 18 decimals is 4 USDC of 6: 4e6 / 1e18 as the pool sees it, and turned around
      const tick = Math.round(Math.log(1e18 / 4e6) / Math.log(1.0001))
      const { prices } = setup({ feeds, pool: { quote: USDC, held: BigNumber.from(10).pow(12), tick } })

      expect((await prices.getPrice(HIGH_TOKEN, 18, ONE))!.usd).toBeCloseTo(4, 2)
    })

    it('has no price from a small pool', async () => {
      const { prices } = setup({ feeds, pool: { quote: WETH, held: ether(MIN_DEPTH / 2000 - 1), tick: 0 } })

      expect(await prices.getPrice(TOKEN, 18, ONE)).toBeUndefined()
    })

    it('says so when it cannot be known what the pool would pay', async () => {
      const { prices } = setup({ feeds, pool: { quote: WETH, held: ether(100), tick: 0, fees: [500, 3000] } })

      expect(await prices.getPrice(TOKEN, 18, ONE)).toMatchObject({ source: 'Uniswap', proceeds: null })
    })

    it('has no price from a pool that does not remember half an hour', async () => {
      const { prices } = setup({ feeds, pool: { quote: WETH, held: ether(100) } })

      expect(await prices.getPrice(TOKEN, 18, ONE)).toBeUndefined()
    })
  })

  it('takes the newer price when the logs can be read again', async () => {
    let isMissing = true
    const { prices } = setup({
      feeds: { [usd(TOKEN)]: { answer: 2, logs: [{ block: 139_999, answer: 3, at: 5 }] } },
      onLogs: () => {
        if (isMissing) throw new Error('chunk not found')
      },
    })
    expect(await prices.getPrice(TOKEN, 18, ONE)).toMatchObject({ usd: 2 })

    isMissing = false
    expect(await prices.getPrice(TOKEN, 18, ONE)).toMatchObject({ usd: 3 })
  })
})
