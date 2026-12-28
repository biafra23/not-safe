import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { getAnchorExpiry, getPeriodAt } from '../anchor'

const ROOT = 'public/ethswarm'

const list = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name)
    return statSync(file).isDirectory() ? list(file) : [path.relative(ROOT, file)]
  })

describe('public/ethswarm', () => {
  it('has the files and the hashes of SOURCE.json', () => {
    const { sha256 } = JSON.parse(readFileSync(`${ROOT}/SOURCE.json`, 'utf8'))
    const files = list(ROOT).filter((file) => file !== 'SOURCE.json')
    const hashes = files.map((file) => [
      file,
      createHash('sha256')
        .update(new Uint8Array(readFileSync(path.join(ROOT, file))))
        .digest('hex'),
    ])
    expect(Object.fromEntries(hashes)).toEqual(sha256)
  })

  it('answers an operation it does not know at once, which client.ts asks for to see that the worker is there', () => {
    const source = readFileSync(`${ROOT}/src/worker.mjs`, 'utf8')
    const listener = source.slice(source.indexOf("self.addEventListener('message'"))
    // Nothing is awaited before, and what is thrown becomes the reply
    const known = listener.slice(0, listener.indexOf('await '))
    expect(known).toContain('if (!op) throw new Error(`unknown operation ${m.op}`)')
    expect(listener).toMatch(/catch \(e\) \{[^]*?type: 'reply', id: m\.id, ok: false/)
  })
})

describe('the age of the built-in block', () => {
  it('ends after 13 more periods of the sync committee', () => {
    expect(new Date(getAnchorExpiry(1943) * 1000).toISOString()).toBe('2027-01-06T03:09:11.000Z')
    expect(getPeriodAt(getAnchorExpiry(1943))).toBe(1957)
    expect(getPeriodAt(getAnchorExpiry(1943) - 1)).toBe(1956)
  })

  it('stops a release that would soon be too old, and no other build', () => {
    const check = (args: string[], env: object) =>
      execFileSync('node', ['scripts/check-swarm-anchor.mjs', ...args], {
        env: { ...process.env, NEXT_PUBLIC_IS_PRODUCTION: '', ...env } as NodeJS.ProcessEnv,
        stdio: 'pipe',
      }).toString()

    expect(check([], { SWARM_ANCHOR_MIN_DAYS: '10000' })).toBe('')
    expect(() => check(['--release'], { SWARM_ANCHOR_MIN_DAYS: '10000' })).toThrow('At least 10000 are needed')
    const production = { NEXT_PUBLIC_IS_PRODUCTION: 'true' }
    expect(() => check([], { ...production, SWARM_ANCHOR_MIN_DAYS: '10000' })).toThrow()
    expect(check([], { ...production, SWARM_ANCHOR_MIN_DAYS: '-10000' })).toContain('can read Ethereum mainnet until')
  })
})
