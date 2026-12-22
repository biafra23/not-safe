import { readFileSync } from 'fs'
import { addOlderSources } from '../client'

const config = readFileSync('public/ethswarm/config.json', 'utf8')
const shipped = readFileSync('public/ethswarm-older.json', 'utf8')
const owners = (text: string) => JSON.parse(text).owners

describe('addOlderSources', () => {
  it('changes nothing without older sources', () => {
    const none = '{"blocks1":{"older":[],"newestFirst":10},"addr1":{"older":[],"newestFirst":20}}'
    expect(JSON.parse(addOlderSources(config, none))).toEqual(JSON.parse(config))
  })

  it('puts the older sources before the newest one', () => {
    const older = [
      { owner: `0x${'01'.repeat(20)}`, first: 1, last: 5 },
      { owner: `0x${'02'.repeat(20)}`, first: 6, last: 9 },
    ]
    const { addr1, ...others } = owners(config)
    const result = owners(addOlderSources(config, JSON.stringify({ addr1: { older, newestFirst: 10 } })))
    expect(result).toEqual({ ...others, addr1: [...older, { owner: addr1, first: 10 }] })
  })

  it('ships sources of both kinds', () => {
    expect(Object.keys(JSON.parse(shipped)).sort()).toEqual(['addr1', 'blocks1'])
    expect(() => addOlderSources(config, shipped)).not.toThrow()
  })
})
