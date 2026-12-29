import { cleanErrorText } from './cleanErrorText'

/** Of the last logged error, without what can be private. Kept until the page is loaded again, and nowhere else */
let lastError = ''

export const getLastError = (): string => lastError

export const setLastError = (message: string) => {
  lastError = cleanErrorText(message) || lastError
}
