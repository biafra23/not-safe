/**
 * The feed of eth2swarm's catalog, which says where on Swarm the data of Ethereum mainnet is (`docs/catalog-feed.md`
 * there). The reader checks its signature against this owner; its topic, `eth2swarm-catalog/1`, is in the reader.
 * The catalog only says where to look: all that is read there is verified as before, and the block that the light client
 * starts from is never taken from it.
 */
export const CATALOG = {
  owner: '0xddb31d6304da1c5c0a4df96c72ee373ea4103fdb',
  /** The newest update when this copy of the app was made (scripts/update-swarm-catalog.mjs). An older one is not used */
  from: 0,
  /** How long the start waits for it, in ms */
  wait: 8_000,
}

/** What the worker says of the catalog on the node in use */
export type CatalogAnswer = {
  used: boolean
  index: number | null
  /** In seconds */
  updated: number | null
  /** When it was read last, in seconds, if it was due to be read again and could not be */
  stale: number | null
  /** Datasets whose newest source this copy of the app cannot read */
  newer: string[]
  error: { name: string; message: string } | null
}

/** Where the addresses of the publishers come from: the catalog, or the list that is built into the app, and why */
export type SwarmSources =
  | { from: 'catalog'; index: number; updated: number; stale: number | null; newer: string[] }
  | { from: 'build'; reason: string; /** Another node may help */ isMissing?: boolean }

export const toSources = (answer: CatalogAnswer): SwarmSources => {
  const { used, index, updated, stale, newer, error } = answer
  if (used && index !== null && updated !== null) return { from: 'catalog', index, updated, stale, newer }
  // Else it was read, but names nothing that this app can use: another node has the same
  const isMissing = index === null
  if (error?.name === 'Missing') {
    const reason = CATALOG.from
      ? 'this node does not have the catalog, or only an update older than this copy of the app'
      : 'this node does not have the catalog'
    return { from: 'build', reason, isMissing }
  }
  if (error?.name === 'Late')
    return { from: 'build', reason: 'this node did not return the catalog in time', isMissing }
  return { from: 'build', reason: error?.message ?? 'the catalog could not be read', isMissing }
}
