// Sets the oldest update of eth2swarm's catalog that the app accepts (`from` in src/services/ethswarm/catalog.ts) to the
// newest one, for the release that is due every two weeks. The update's signature is checked against the owner there.
//
//   node scripts/update-swarm-catalog.mjs                from the public gateway
//   node scripts/update-swarm-catalog.mjs http://…:1633  from this node

import { readFileSync, writeFileSync } from 'node:fs'
import { load } from '../public/ethswarm/wasm/e2s.mjs'
import { currentCatalog } from '../public/ethswarm/wasm/catalog.mjs'
import { httpSource } from '../public/ethswarm/src/transport.mjs'
import { ReadQueue } from '../public/ethswarm/src/queue.mjs'

const fail = (message) => {
  console.error(`${message}: nothing was changed.`)
  process.exit(1)
}

const node = process.argv[2] ?? 'https://api.gateway.ethswarm.org'
const file = new URL('../src/services/ethswarm/catalog.ts', import.meta.url)
const text = readFileSync(file, 'utf8')
const owner = /owner: '(0x[0-9a-f]{40})'/.exec(text)?.[1]
const from = /\n  from: (\d+),/.exec(text)?.[1]
if (!owner || from === undefined) fail('catalog.ts has no owner or no `from`')

const e2s = await load(readFileSync(new URL('../public/ethswarm/wasm/ethswarm_wasm.wasm', import.meta.url)))
const kept = new Map()
const store = { get: async (key) => kept.get(key), put: async (key, value) => void kept.set(key, value) }
const answer = await currentCatalog(e2s, httpSource(node, new ReadQueue({})), store, {
  owner,
  now: Date.now() / 1000,
  from: Number(from),
})
if (answer.error || !answer.catalog) fail(`The catalog could not be read from ${node} (${answer.error?.message})`)
// Its owner's feed only names another one: that one counts its updates anew
if (answer.owner.toLowerCase() !== owner)
  fail(`The catalog moved to ${answer.owner}. Set \`owner\` and \`from\` by hand`)

writeFileSync(file, text.replace(`\n  from: ${from},`, `\n  from: ${answer.index},`))
console.log(`update ${answer.index}, before ${from}`)
process.exit(0)
