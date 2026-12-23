// Sets the block that the light client starts from (`anchor` in public/ethswarm/config.json) to the first one of a
// newer sync committee period, for the release that is due every two weeks. scripts/update-ethswarm.mjs puts
// eth2swarm's own anchor back, so run this one after it.
//
//   node scripts/update-swarm-anchor.mjs            the newest period
//   node scripts/update-swarm-anchor.mjs 1944       that period
//   node scripts/update-swarm-anchor.mjs 1944 0x…   and only if its root is this one, for example the one from Swarm
//
// Everything the app verifies rests on this root. So it does not come from Swarm, but from beacon nodes of operators
// that have nothing to do with each other: at least two have to answer, and all answers have to be the same.

import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { getAnchorExpiry, getPeriodAt, SLOTS_PER_PERIOD } from '../src/services/ethswarm/anchor.js'

const BEACON_NODES = ['https://ethereum-beacon-api.publicnode.com', 'https://lodestar-mainnet.chainsafe.io']
/** An empty first slot: the block before it counts */
const MAX_EMPTY_SLOTS = 32

const fail = (message) => {
  console.error(message)
  process.exit(1)
}

const getRoot = async (node, firstSlot) => {
  for (let slot = firstSlot; slot > firstSlot - MAX_EMPTY_SLOTS; slot--) {
    const response = await fetch(`${node}/eth/v1/beacon/headers/${slot}`, { signal: AbortSignal.timeout(30_000) })
    if (response.status === 404) continue
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const { data, finalized } = await response.json()
    if (!finalized) throw new Error(`the block of slot ${slot} is not final yet`)
    return data.root
  }
  throw new Error(`no block at slot ${firstSlot} or shortly before`)
}

const period = Number(process.argv[2] ?? getPeriodAt(Date.now() / 1000))
const expected = process.argv[3]?.toLowerCase()
if (!Number.isInteger(period)) fail('usage: node scripts/update-swarm-anchor.mjs [period] [root]')

const roots = []
for (const node of BEACON_NODES) {
  try {
    const root = await getRoot(node, period * SLOTS_PER_PERIOD)
    if (!/^0x[0-9a-f]{64}$/.test(root)) throw new Error('its answer is no root')
    roots.push(root)
    console.log(`${root} ${node}`)
  } catch (e) {
    console.error(`${node}: ${e.message}`)
  }
}
if (roots.length < 2) fail('Fewer than two beacon nodes answered: nothing was changed.')
if (new Set(expected ? [...roots, expected] : roots).size > 1) fail('The roots differ: nothing was changed.')

const dir = new URL('../public/ethswarm/', import.meta.url)
const read = (name) => JSON.parse(readFileSync(new URL(name, dir), 'utf8'))
const write = (name, value) => {
  const text = JSON.stringify(value, null, 2) + '\n'
  writeFileSync(new URL(name, dir), text)
  return createHash('sha256').update(text).digest('hex')
}

const hash = write('config.json', { ...read('config.json'), anchor: { period, root: roots[0] } })
const source = read('SOURCE.json')
write('SOURCE.json', { ...source, sha256: { ...source.sha256, 'config.json': hash } })
console.log(`period ${period}: verifies until ${new Date(getAnchorExpiry(period) * 1000).toISOString()}`)
