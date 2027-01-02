import { cleanErrorText, LEFT_OUT } from './cleanErrorText'

/** Of the last logged error, without what can be private. Kept until the page is loaded again, and nowhere else */
let lastError = ''

export const getLastError = (): string => lastError

export const setLastError = (message: string) => {
  // Not the one before, which would be taken for this one
  if (message) lastError = cleanErrorText(message) || LEFT_OUT
}
