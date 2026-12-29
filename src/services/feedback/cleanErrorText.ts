const MAX_LENGTH = 300
/** Nothing behind it is looked at: some errors quote a whole request */
const MAX_INPUT = 2_000
const LEFT_OUT = '[…]'

/** What stands in quotes is mostly a value. An apostrophe within a word is none */
const QUOTED = /"[^"]*"?|`[^`]*`?|“[^”]*”?|(?<![\p{L}\d])'[^']*'?/gu
/** Requests and lists of values, up to the end where they are not closed */
const NESTED = /[{[][^]*[}\]]|[{[][^]*$/g

/** A word, maybe with a hyphen or an apostrophe, or a constant such as CALL_EXCEPTION, with its punctuation */
const WORD = /^\(?(?:\p{L}{1,20}(?:[-'’]\p{L}{1,20}){0,2}|[A-Z]{2,20}(?:_[A-Z]{1,20}){1,4})\)?[.,:;!?]{0,3}\)?$/u
/** The number of an error, which is the only number that is kept: any other can be an amount */
const CODE = /^\(?-?\d{3,5}\)?[.,:;]?\)?$/
const BEFORE_CODE = /^\(?(?:code|status|http|error)[:]?$/i

/**
 * The text of an error for a public report. Only plain words and the codes of errors are kept, and everything else is
 * left out: addresses, hashes, data, amounts, links, names of hosts and ENS names, and whatever nobody thought of.
 */
export const cleanErrorText = (text: string): string => {
  const words = text
    .slice(0, MAX_INPUT)
    .replace(NESTED, ` ${LEFT_OUT} `)
    .replace(QUOTED, ` ${LEFT_OUT} `)
    .split(/\s+/)
    .filter(Boolean)

  const cleaned = words
    .map((word, i) => (WORD.test(word) || (CODE.test(word) && BEFORE_CODE.test(words[i - 1] ?? '')) ? word : LEFT_OUT))
    .filter((word, i, all) => word !== LEFT_OUT || all[i - 1] !== LEFT_OUT)
    .join(' ')
  if (!/\p{L}/u.test(cleaned)) return ''
  return cleaned.length > MAX_LENGTH ? `${cleaned.slice(0, MAX_LENGTH)}…` : cleaned
}
