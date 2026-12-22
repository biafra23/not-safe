// Fails when the app about to be built could read mainnet for a few days only: the block its light client starts from,
// in public/ethswarm/config.json, is refused about 15 days after it was made. A copy on IPFS or Swarm is not updated.
//
//   node scripts/check-swarm-anchor.mjs            in a production build (NEXT_PUBLIC_IS_PRODUCTION=true)
//   node scripts/check-swarm-anchor.mjs --release  always
//
// SWARM_ANCHOR_MIN_DAYS=<days> asks for less than 10 days, for a build that is only a test.

import { readFileSync } from 'node:fs'
import { getAnchorExpiry } from '../src/services/ethswarm/anchor.js'

if (process.argv.includes('--release') || process.env.NEXT_PUBLIC_IS_PRODUCTION === 'true') {
  const minDays = Number(process.env.SWARM_ANCHOR_MIN_DAYS || 10)
  const config = JSON.parse(readFileSync(new URL('../public/ethswarm/config.json', import.meta.url), 'utf8'))
  const expiry = getAnchorExpiry(config.anchor.period)
  const days = (expiry - Date.now() / 1000) / (24 * 60 * 60)
  const date = new Date(expiry * 1000).toISOString().slice(0, 16)
  const text = `this build can read Ethereum mainnet until ${date} UTC, ${days.toFixed(1)} days from now`

  // Also when the limit is no number
  if (!(days >= minDays)) {
    console.error(`${text}. At least ${minDays} are needed: update public/ethswarm (scripts/update-ethswarm.mjs).`)
    process.exit(1)
  }
  console.log(text)
}
