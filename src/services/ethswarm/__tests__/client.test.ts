import { readFileSync } from 'fs'
import { addGaps, addOlderSources, getConfigText, type SwarmEntries } from '../client'

const config = readFileSync('public/ethswarm/config.json', 'utf8')
const shipped = readFileSync('public/ethswarm-older.json', 'utf8')
const owners = (text: string) => JSON.parse(text).owners

describe('addOlderSources', () => {
  it('changes nothing without older sources', () => {
    const none = '{"blocks1":{"older":[]},"addr1":{"older":[]}}'
    expect(JSON.parse(addOlderSources(config, none))).toEqual(JSON.parse(config))
  })

  it('puts the older sources before the newest one', () => {
    const older = [
      { owner: `0x${'01'.repeat(20)}`, first: 1, last: 5 },
      { owner: `0x${'02'.repeat(20)}`, first: 6, last: 9 },
    ]
    const { addr1, ...others } = owners(config)
    const result = owners(
      addOlderSources(config, JSON.stringify({ addr1: { older, newestOwner: addr1, newestFirst: 10 } })),
    )
    expect(result).toEqual({ ...others, addr1: [...older, { owner: addr1, first: 10 }] })
  })

  it('ships what fits the newest sources', () => {
    const older = JSON.parse(shipped)
    expect(Object.keys(older).sort()).toEqual(['addr1', 'blocks1', 'state1Versions'])
    for (const dataset of ['addr1', 'blocks1']) {
      // Fails when the worker's configuration names other sources: `newestFirst` has to follow
      expect(older[dataset].newestOwner).toBe(owners(config)[dataset])
      // Without a gap or an overlap: the worker reads each block from one of them
      const sources = [...older[dataset].older, { first: older[dataset].newestFirst }]
      sources.slice(1).forEach(({ first }, i) => expect(sources[i].last).toBe(first - 1))
    }
    expect(JSON.parse(config).release).toContain(`blocks from ${older.blocks1.newestFirst} `)
    expect(() => addOlderSources(config, shipped)).not.toThrow()
  })

  it('names further owners of the versions of accounts', () => {
    const state1Versions = [`0x${'03'.repeat(20)}`]
    const result = JSON.parse(addOlderSources(config, JSON.stringify({ state1Versions })))
    expect(result).toEqual({ ...JSON.parse(config), state1Versions })
    // Beside those that the worker's configuration names itself
    const own = `0x${'04'.repeat(20)}`
    const named = JSON.stringify({ ...JSON.parse(config), state1Versions: [own, ...state1Versions] })
    const joined = JSON.parse(addOlderSources(named, JSON.stringify({ state1Versions })))
    expect(joined.state1Versions).toEqual([own, ...state1Versions])
  })

  it('refuses to put them before another source than they were made for', () => {
    const older = [{ owner: `0x${'01'.repeat(20)}`, first: 1, last: 5 }]
    const other = JSON.stringify({ addr1: { older, newestOwner: `0x${'09'.repeat(20)}`, newestFirst: 10 } })
    expect(() => addOlderSources(config, other)).toThrow('addr1')
  })
})

describe('getConfigText', () => {
  const older = JSON.stringify({
    addr1: {
      ...{ older: [{ owner: `0x${'01'.repeat(20)}`, first: 1, last: 5 }], newestFirst: 10 },
      newestOwner: owners(config).addr1,
    },
  })
  const parse = jest.fn(() => ({}))
  const refuse = () => {
    throw new Error('config: not valid')
  }

  it('leaves out only the source that something is wrong with', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    const state1Versions = [`0x${'03'.repeat(20)}`]
    const both = JSON.stringify({ ...JSON.parse(older), state1Versions })
    const wrongOwner = both.replace(owners(config).addr1, `0x${'09'.repeat(20)}`)
    expect(JSON.parse(await getConfigText(config, async () => wrongOwner, parse))).toEqual({
      ...JSON.parse(config),
      state1Versions,
    })
    const refuseVersions = (text: string) => ('state1Versions' in JSON.parse(text) ? refuse() : {})
    expect(await getConfigText(config, async () => both, refuseVersions)).toBe(addOlderSources(config, older))
    expect(warn).toHaveBeenCalledTimes(2)
    warn.mockRestore()
  })

  it('connects without the older sources when they cannot be used', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await getConfigText(config, async () => older, parse)).toBe(addOlderSources(config, older))
    expect(warn).not.toHaveBeenCalled()

    expect(await getConfigText(config, () => Promise.reject(new Error('HTTP 404')), parse)).toBe(config)
    expect(await getConfigText(config, async () => '{"addr1"', parse)).toBe(config)
    expect(await getConfigText(config, async () => older, refuse)).toBe(config)
    expect(warn).toHaveBeenCalledTimes(3)
    warn.mockRestore()
  })
})

describe('addGaps', () => {
  it('joins what later pages say of the gaps, newest first', () => {
    const page = (...gaps: Array<{ first: number; last: number }>) => ({ gaps } as SwarmEntries)
    const one = addGaps([], page({ first: 86, last: 88 }))
    expect(addGaps(one, {} as SwarmEntries)).toEqual([{ first: 86, last: 88 }])
    expect(addGaps(one, page({ first: 81, last: 88 }, { first: 0, last: 9 }))).toEqual([
      { first: 81, last: 88 },
      { first: 0, last: 9 },
    ])
    expect(addGaps(one, page({ first: 80, last: 85 }))).toEqual([{ first: 80, last: 88 }])
  })
})
