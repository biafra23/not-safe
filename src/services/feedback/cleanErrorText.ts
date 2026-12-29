const MAX_LENGTH = 300
/** Nothing behind it is looked at: some errors quote a whole request */
const MAX_INPUT = 2_000
export const LEFT_OUT = '[…]'

/**
 * What stands in quotes is mostly a value. As quotes can stand within quotes, all from the first one to the last one is
 * left out, or to the end where there is only one.
 */
const QUOTED = /["'`“”„«»‘’][^]*["'`“”„«»‘’]|["'`“”„«»‘’][^]*$/g
/** Not a quote. Without a lookbehind, which not every browser that the app runs in can parse */
const APOSTROPHE = /(\p{L})['’](?=\p{L})/gu
/** In the place of an apostrophe meanwhile. No text has it, and nothing else would keep it */
const MARK = '\uE000'
/** Requests and lists of values, up to the end where they are not closed */
const NESTED = /[{[][^]*[}\]]|[{[][^]*$/g

/** When a block was (`addBlockTimes`), in the user's own time zone, which tells where they are */
const BLOCK_TIME = /(\d{8}) \([^()]*\)/g

/** A word or a constant such as CALL_EXCEPTION, with its punctuation. With a hyphen it can be the name of a host */
const WORD = /^\(?(?:\p{L}{1,20}(?:['’]\p{L}{1,3})?|[A-Z]{2,20}(?:_[A-Z]{1,20}){1,4})\)?[.,:;!?]{0,3}\)?$/u
/** The code of an error, which is the only number that is kept: any other can be an amount */
const CODE = /^\(?(?:-?\d{3,5}|#\d{1,4})\)?[.,:;]?\)?$/
const BEFORE_CODE = /^\(?(?:code|status|http):?$/i
/** Such as React's. Another number after this word can be an amount */
const ERROR_NUMBER = /^#\d{1,4}[.,:;]?$/
/** Of the Safe's contracts */
const SAFE_CODE = /^\(?GS\d{3}\)?[.,:;]?\)?$/
/** The name of a host is mostly what follows */
const BEFORE_HOST = /^\(?(?:ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|EAI_AGAIN|host|hostname):?$/i

/**
 * The text of an error for a public report. Only plain words and the codes of errors are kept, and everything else is
 * left out: addresses, hashes, data, amounts, links, names of hosts and ENS names, and whatever nobody thought of.
 * A name that is made of plain words can't be told from others, so the user sees the text and can change it.
 */
export const cleanErrorText = (text: string): string => {
  const words = text
    .slice(0, MAX_INPUT)
    .replace(BLOCK_TIME, '$1')
    .replace(NESTED, ` ${LEFT_OUT} `)
    .replaceAll(MARK, ' ')
    .replace(APOSTROPHE, `$1${MARK}`)
    .replace(QUOTED, ` ${LEFT_OUT} `)
    .replaceAll(MARK, "'")
    .split(/\s+/)
    .filter(Boolean)

  const cleaned = words
    .map((word, i) => {
      const previous = words[i - 1] ?? ''
      const isCode = BEFORE_CODE.test(previous) || (ERROR_NUMBER.test(word) && /^\(?error$/i.test(previous))
      const isKept = SAFE_CODE.test(word) || (CODE.test(word) ? isCode : WORD.test(word))
      return isKept && !BEFORE_HOST.test(previous) ? word : LEFT_OUT
    })
    .filter((word, i, all) => word !== LEFT_OUT || all[i - 1] !== LEFT_OUT)
    .join(' ')
  if (!/\p{L}/u.test(cleaned)) return ''
  return cleaned.length > MAX_LENGTH ? `${cleaned.slice(0, MAX_LENGTH)}…` : cleaned
}
