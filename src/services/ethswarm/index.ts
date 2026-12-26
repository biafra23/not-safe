import chains from '@/config/chains'

/** The network read from Swarm. The others have no data there and keep their RPC. */
export const isSwarmChain = (chainId: string | undefined): boolean => chainId === chains.eth

export const READ_ONLY_MESSAGE =
  'Read-only: Ethereum mainnet is shown from Swarm as of a past block, so signing and executing are switched off'

/** Throws where something would be signed or sent on a network whose state is not current. */
export const assertNotReadOnly = (chainId: string | undefined) => {
  if (isSwarmChain(chainId)) throw new Error(READ_ONLY_MESSAGE)
}

/** Mainnet Swarm's public gateway. Same as in public/ethswarm/src/node.mjs */
export const SWARM_GATEWAY = 'https://api.gateway.ethswarm.org'
