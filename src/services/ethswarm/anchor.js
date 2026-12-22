// Plain JavaScript, because scripts/check-swarm-anchor.mjs runs it in Node.js as well

const GENESIS = 1606824023
const PERIOD_SECONDS = 256 * 32 * 12
/** `weakSubjectivityPeriods` of mainnet in eth2swarm: the light client accepts no anchor that is older */
const MAX_AGE_PERIODS = 13

/**
 * Until when, in seconds, the light client starts from the block that is built into the app: that of the sync committee
 * period in public/ethswarm/config.json. A browser that keeps a newer state from an earlier visit can go on after that.
 *
 * @param {number} period
 * @returns {number}
 */
export const getAnchorExpiry = (period) => GENESIS + (period + MAX_AGE_PERIODS + 1) * PERIOD_SECONDS
