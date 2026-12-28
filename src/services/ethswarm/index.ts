import chains from '@/config/chains'

/** The network read from Swarm. The others have no data there and keep their RPC. */
export const isSwarmChain = (chainId: string | undefined): boolean => chainId === chains.eth

/** Of the build: signing on the network that is read from Swarm is switched off unless it says otherwise */
const isSigningOn = (): boolean => process.env.NEXT_PUBLIC_SWARM_SIGNING === 'true'

/** Nothing can be signed or sent there */
export const isReadOnlyChain = (chainId: string | undefined): boolean => isSwarmChain(chainId) && !isSigningOn()

export const READ_ONLY_MESSAGE = 'This version is read-only on Ethereum mainnet: signing and executing are switched off'

/** Throws where something would be signed or sent on a read-only network. */
export const assertNotReadOnly = (chainId: string | undefined) => {
  if (isReadOnlyChain(chainId)) throw new Error(READ_ONLY_MESSAGE)
}

/** For what needs an RPC to be prepared or followed, with or without signing */
export const NOT_FROM_SWARM_MESSAGE = 'Not available on Ethereum mainnet, as it is read from Swarm'
export const assertNotFromSwarm = (chainId: string | undefined) => {
  if (isSwarmChain(chainId)) throw new Error(isReadOnlyChain(chainId) ? READ_ONLY_MESSAGE : NOT_FROM_SWARM_MESSAGE)
}

/** Mainnet Swarm's public gateway. Same as in public/ethswarm/src/node.mjs */
export const SWARM_GATEWAY = 'https://api.gateway.ethswarm.org'
