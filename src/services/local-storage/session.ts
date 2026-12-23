import Storage from './Storage'
import { getBrowserStorage } from './sharedOrigin'

const session = new Storage(getBrowserStorage('sessionStorage'))

export default session
