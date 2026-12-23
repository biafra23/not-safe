import Storage from './Storage'
import { getBrowserStorage } from './sharedOrigin'

const local = new Storage(getBrowserStorage('localStorage'))

export const localItem = <T>(key: string) => ({
  get: () => local.getItem<T>(key),
  set: (value: T) => local.setItem<T>(key, value),
  remove: () => local.removeItem(key),
})

export default local
