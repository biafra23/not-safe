/** The light client refuses the block that is built into the app: the same on every node */
export class ExpiredError extends Error {
  /** `expires`: since when, in seconds */
  constructor(readonly expires: number, reason: string) {
    super(`This copy of the app is too old to verify the chain, please open a newer one: ${reason}`)
    this.name = 'ExpiredError'
  }
}

/** Of what is asked of a reader that was closed. Asking again does not help */
export class ClosedError extends Error {
  constructor() {
    super('The Swarm reader was closed')
    this.name = 'ClosedError'
  }
}

/** The chain dropped the block that the state is of, and the node has no other newer one than that of the snapshot */
export class DroppedError extends Error {
  constructor() {
    super('the block it was read at is not part of Ethereum any more')
    this.name = 'DroppedError'
  }
}
