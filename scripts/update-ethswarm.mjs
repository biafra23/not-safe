// Copies eth2swarm's worker (light client, verified readers, EVM and the JSON-RPC subset) into
// public/ethswarm/, from a checkout whose two wasm modules are built:
//
//   cargo build --locked -p ethswarm-wasm --target wasm32-unknown-unknown --profile wasm
//   cargo build --locked -p ethswarm-evm --target wasm32-unknown-unknown --profile wasm
//   node scripts/update-ethswarm.mjs <path to the eth2swarm checkout>
//
// public/ethswarm/SOURCE.json records the commit, and local commits that are not on eth2swarm's
// main branch yet are kept beside it as LOCAL.patch, so what is served can be rebuilt.

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const checkout = process.argv[2]
if (!checkout) {
  console.error('usage: node scripts/update-ethswarm.mjs <eth2swarm checkout>')
  process.exit(1)
}

const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public/ethswarm')
const from = (...p) => path.join(checkout, ...p)
const git = (...args) => execFileSync('git', ['-C', checkout, ...args], { encoding: 'utf8', maxBuffer: 1 << 26 })

if (git('status', '--porcelain', '--', 'explorer', 'crates').trim()) {
  console.error('the checkout has uncommitted changes: commit them first, so the recorded commit is what is copied')
  process.exit(1)
}

rmSync(out, { recursive: true, force: true })
mkdirSync(path.join(out, 'src'), { recursive: true })
mkdirSync(path.join(out, 'wasm'), { recursive: true })

// The modules the worker loads, and node.mjs, which the page loads: every relative import from there on.
const copied = new Set()
const copyModule = (name) => {
  if (copied.has(name)) return
  copied.add(name)
  const source = from('explorer/src', name)
  cpSync(source, path.join(out, 'src', name))
  for (const [, next] of readFileSync(source, 'utf8').matchAll(/(?:from\s+|import\s*\(\s*)'\.\/([\w.-]+\.mjs)'/g))
    copyModule(next)
}
;['worker.mjs', 'node.mjs', 'config.mjs', 'freedom.mjs'].forEach(copyModule)

for (const f of readdirSync(from('crates/wasm/js')).filter((f) => f.endsWith('.mjs'))) {
  cpSync(from('crates/wasm/js', f), path.join(out, 'wasm', f))
}
for (const f of ['ethswarm_wasm.wasm', 'ethswarm_evm.wasm']) {
  cpSync(from('target/wasm32-unknown-unknown/wasm', f), path.join(out, 'wasm', f))
}
cpSync(from('explorer/configs/mainnet.json'), path.join(out, 'config.json'))
for (const f of ['LICENSE', 'NOTICE']) cpSync(from(f), path.join(out, f))

const commit = git('rev-parse', 'HEAD').trim()
const published = git('merge-base', 'HEAD', 'origin/main').trim()
if (commit !== published)
  writeFileSync(path.join(out, 'LOCAL.patch'), git('format-patch', '--stdout', `${published}..HEAD`))

const files = {}
const walk = (dir) => {
  for (const f of readdirSync(dir).sort()) {
    const p = path.join(dir, f)
    if (statSync(p).isDirectory()) walk(p)
    else files[path.relative(out, p)] = createHash('sha256').update(readFileSync(p)).digest('hex')
  }
}
walk(out)
const source = {
  repository: 'https://github.com/VesperBats/eth2swarm',
  commit: published,
  ...(commit === published ? {} : { localCommit: commit, localPatch: 'LOCAL.patch' }),
  sha256: files,
}
writeFileSync(path.join(out, 'SOURCE.json'), JSON.stringify(source, null, 2) + '\n')
console.log(`public/ethswarm: ${Object.keys(files).length} files of eth2swarm ${commit}`)
