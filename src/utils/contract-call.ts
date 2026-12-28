import uniqBy from 'lodash/uniqBy'
import {
  defaultAbiCoder,
  Fragment,
  type FunctionFragment,
  hexDataLength,
  Interface,
  type ParamType,
} from 'ethers/lib/utils'
import { validateAddress, validateHexData } from './validation'

/** Comments, and the text in quotes, which can hold anything */
const NO_CODE = /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\/\*[^]*?\*\/|\/\/.*/g
/** The start of a contract or an interface around its functions */
const CONTRACT = /\b(?:contract|interface|library)\s+\w[^;{}]*\{/g
/** What looks like a function without that word before it, and is none */
const NO_FUNCTION =
  /^(receive|fallback|constructor|function|mapping|if|for|while|returns?|require|assert|revert|catch|override|using)$/

const matchAt = (pattern: RegExp, text: string, at: number) => {
  const sticky = new RegExp(pattern.source, 'y')
  sticky.lastIndex = at
  return sticky.exec(text)
}

/** Where the bracket closes that is open before `at` */
const findClosing = (text: string, at: number, [open, close]: string): number => {
  let depth = 1
  for (let i = at; i < text.length; i++) {
    if (text[i] === open) depth++
    if (text[i] === close && --depth === 0) return i
  }
  return text.length
}

/** The same text, as long as before, with spaces for all that is in brackets */
const blankBrackets = (text: string): string => {
  let depth = 0
  return Array.from({ length: text.length }, (_, i) => {
    if (text[i] === ')' && depth > 0) depth--
    const shown = depth ? ' ' : text[i]
    if (text[i] === '(') depth++
    return shown
  }).join('')
}

/** Arguments of a function start with a type, and those of a modifier or a call with a value */
const DECLARED =
  /^\s*((address|bool|string|bytes\d*|u?int\d*|tuple)\b(?!\s*[.(])|(?!new\b)[a-z_$][\w$.]*(\[\d*\])*\s+[\w$])/i

/** Where a function ends: there, or where a line has a name and brackets */
const NEXT = /[;{}]|\bfunction\s+[\w$]|\n\s*(?!(?:returns|override)\b)[\w$]+\s*\(/g

type Header = { name: string; params: string; modifiers: string; hasWord: boolean }

/**
 * Functions as in Solidity, over as many lines as they take, without what they do. The word `function` can be left out
 * where a line starts with the name, unless there is a contract around them, which has more that looks so
 */
const readHeaders = (source: string): Header[] => {
  const code = source.replace(NO_CODE, ' ')
  const text = code.replace(CONTRACT, ';')
  const isWhole = text !== code
  const isSource = isWhole || /[;{]/.test(text)
  const flat = blankBrackets(text)
  let found: Header[] = []
  let isStart = true
  let i = 0
  while (i < text.length) {
    const char = text[i]
    if (/\s/.test(char)) {
      isStart ||= char === '\n'
      i++
    } else if (char === '{') {
      i = findClosing(text, i + 1, '{}') + 1
      isStart = true
    } else if (char === ';' || char === '}') {
      // Without its start here, this can be the end of a body, and calls that came before were in it
      if (char === '}') found = found.filter(({ hasWord, params }) => hasWord || DECLARED.test(params))
      i++
      isStart = true
    } else {
      const header = matchAt(/(function\s+)?([\w$]+)\s*\(/, text, i)
      if (!header || (!header[1] && (!isStart || isWhole))) {
        i += matchAt(/[\w$]+/, text, i)?.[0].length ?? 1
        isStart = false
        continue
      }
      const start = i + header[0].length
      const end = findClosing(text, start, '()')
      if (end === text.length) throw new Error('No end of the arguments')
      NEXT.lastIndex = end + 1
      let next = NEXT.exec(flat)
      // In source text, such a line can also be a modifier
      while (header[1] && isSource && next?.[0].endsWith('(') && !DECLARED.test(text.slice(NEXT.lastIndex))) {
        next = NEXT.exec(flat)
      }
      const modifiers = flat.slice(end + 1, next?.index)
      if (header[1] || !NO_FUNCTION.test(header[2])) {
        const params = text.slice(start, end).replace(/\s+/g, ' ').trim()
        found.push({ name: header[2], params, modifiers, hasWord: !!header[1] })
      }
      i = end + 1 + modifiers.length
      isStart = true
    }
  }
  return found
}

const isElementary = (type: string): boolean => {
  const [, name, size] = /^(address|bool|string|bytes|u?int)(\d*)$/.exec(type) ?? []
  if (name === 'bytes') return !size || (+size >= 1 && +size <= 32)
  if (name?.endsWith('int')) return +size >= 8 && +size <= 256 && +size % 8 === 0
  return !!name && !size
}

/** ethers takes any name of a type, such as that of a contract, and fails only where it is used */
const getUnknownTypes = (param: ParamType): string[] => {
  if (param.baseType === 'array') return getUnknownTypes(param.arrayChildren)
  if (param.baseType === 'tuple') return param.components.flatMap(getUnknownTypes)
  return isElementary(param.type) ? [] : [param.type]
}

/** What a compiler or ethers writes: a list, also within an object, or one function alone */
const readItems = (text: string): any[] => {
  const json = JSON.parse(text)
  return Array.isArray(json) ? json : json.abi ?? [json]
}

/** Whether `text` says for sure which function takes ETH. Who types one from memory leaves out `payable` */
export const isPayableKnown = (text: string): boolean => {
  try {
    return readItems(text).every((item) => typeof item === 'object')
  } catch {
    return false
  }
}

/** Source text without a function is still that */
const OTHER_SOURCE =
  /\b(contract|interface|library)\s+\w[^;{}]*\{|\bevent\s+\w+\s*\(|^\s*(receive|fallback|constructor)\s*\(/m

/** `problem`: why the function cannot be called from here */
type Parsed = { name: string; fragment?: FunctionFragment; isCallable: boolean; problem?: string }

const parse = (name: string, isCallable: boolean, item: any): Parsed => {
  try {
    const fragment = Fragment.from(item) as FunctionFragment
    const [unknown] = fragment.inputs.flatMap(getUnknownTypes)
    if (!unknown) return { name, isCallable: isCallable && !fragment.constant, fragment }
    return { name, isCallable, problem: `${unknown} is no type of an ABI: a contract is an address, an enum a uint8` }
  } catch {
    return { name, isCallable, problem: `The arguments of ${name} cannot be read` }
  }
}

const parseText = (text: string): Parsed[] =>
  readHeaders(text).map(({ name, params, modifiers }) => {
    const isCallable = !/\b(internal|private|view|pure|constant)\b/.test(modifiers)
    return parse(name, isCallable, `function ${name}(${params})${/\bpayable\b/.test(modifiers) ? ' payable' : ''}`)
  })

/** A contract's ABI as JSON, alone or in a compiler's output, or functions as in Solidity */
const parseAll = (text: string): Parsed[] => {
  if (!/^[[{]/.test(text)) return parseText(text)
  return readItems(text).flatMap((item) => {
    if (typeof item === 'string') return parseText(item)
    if (item.type !== 'function') return []
    return parse(item.name, !item.constant && !/^(view|pure)$/.test(item.stateMutability), item)
  })
}

/**
 * The functions in `text` that can change something, which are those a transaction is for, and the names of those that
 * cannot be read. Throws what to tell the user where there is none
 */
export const readFunctions = (text: string): { functions: FunctionFragment[]; unread: string[] } => {
  const trimmed = text.trim()
  if (!trimmed) return { functions: [], unread: [] }

  let all: Parsed[] | undefined
  try {
    all = parseAll(trimmed)
  } catch {}
  if (!all || (!all.length && !/^[[{]/.test(trimmed) && !OTHER_SOURCE.test(trimmed))) {
    throw new Error('Neither an ABI in JSON nor a function such as transfer(address to, uint256 value)')
  }
  const callable = all.filter(({ isCallable }) => isCallable)
  const functions = callable.flatMap(({ fragment }) => fragment ?? [])
  if (!functions.length) {
    throw new Error(callable[0]?.problem ?? 'There is no function in it that changes anything')
  }
  return {
    functions: uniqBy(functions, (item) => item.format()),
    unread: callable.filter(({ fragment }) => !fragment).map(({ name }) => name),
  }
}

const isList = ({ baseType }: ParamType) => baseType === 'array' || baseType === 'tuple'

const readValue = (param: ParamType, value: unknown): unknown => {
  const { baseType, type } = param

  if (baseType === 'array') {
    if (!Array.isArray(value)) throw new Error(`${type} needs a list in JSON, such as ["1", "2"]`)
    return value.map((item) => readValue(param.arrayChildren, item))
  }
  if (baseType === 'tuple') {
    const { components } = param
    const isObject = !!value && typeof value === 'object'
    const items = Array.isArray(value)
      ? value
      : isObject
      ? components.map(({ name }) => (value as Record<string, unknown>)[name])
      : []
    if (items.length !== components.length || items.includes(undefined)) {
      throw new Error(`Needs ${components.length} values: ${components.map((item) => item.format('full')).join(', ')}`)
    }
    return components.map((item, i) => readValue(item, items[i]))
  }
  if (type === 'bool') {
    if (!/^(true|false)$/.test(String(value))) throw new Error('Either true or false')
    return String(value) === 'true'
  }
  if (type === 'string') {
    if (typeof value !== 'string') throw new Error('Text needs quotes')
    return value
  }

  // A number in JSON may have lost its last digits
  if (typeof value !== 'string' && !Number.isSafeInteger(value)) throw new Error(`${type} needs quotes`)
  const text = String(value).trim()
  if (type === 'address') {
    const error = validateAddress(text)
    if (error) throw new Error(error)
    return text
  }
  if (type.startsWith('bytes')) {
    const error = text ? validateHexData(text) : 'Hex data is required, 0x for none'
    if (error) throw new Error(error)
    const size = Number(type.slice('bytes'.length))
    if (size && hexDataLength(text) !== size) throw new Error(`Needs ${size} bytes`)
    return text
  }
  if (!/^(-?\d+|0x[0-9a-f]+)$/i.test(text)) throw new Error('A whole number is required')
  return text
}

/** What the user typed for one argument. Lists and structs are in JSON. Throws what to tell the user */
export const parseArgument = (param: ParamType, text: string): unknown => {
  let value: unknown = text
  if (isList(param)) {
    try {
      value = JSON.parse(text)
    } catch {
      throw new Error(`${param.format()} is written in JSON, such as ["1", "2"]`)
    }
  }
  const parsed = readValue(param, value)
  try {
    defaultAbiCoder.encode([param], [parsed])
  } catch {
    throw new Error(`Not a value of ${param.format()}`)
  }
  return parsed
}

export const encodeCall = (fragment: FunctionFragment, args: string[]): string =>
  new Interface([fragment]).encodeFunctionData(
    fragment,
    fragment.inputs.map((param, i) => parseArgument(param, args[i] ?? '')),
  )

const toPlain = (param: ParamType, value: any): unknown => {
  if (param.baseType === 'array') return value.map((item: unknown) => toPlain(param.arrayChildren, item))
  if (param.baseType === 'tuple') return param.components.map((item, i) => toPlain(item, value[i]))
  return param.type === 'bool' ? value : String(value)
}

/** The arguments in `calldata` as the user would type them, or undefined if it is no call of this function alone */
export const decodeCall = (fragment: FunctionFragment, calldata: string): string[] | undefined => {
  try {
    const coder = new Interface([fragment])
    const values = coder.decodeFunctionData(fragment, calldata)
    // Nothing may be left out of what is shown
    if (coder.encodeFunctionData(fragment, values) !== calldata.toLowerCase()) return
    return fragment.inputs.map((param, i) => {
      const plain = toPlain(param, values[i])
      return isList(param) ? JSON.stringify(plain) : String(plain)
    })
  } catch {}
}
