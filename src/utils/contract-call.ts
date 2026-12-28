import { defaultAbiCoder, Fragment, FunctionFragment, hexDataLength, Interface, type ParamType } from 'ethers/lib/utils'
import { validateAddress, validateHexData } from './validation'

/** Where a line starts another function, and is not the rest of the one before */
const NEXT_FUNCTION = /^\s*(function\s|(?!(?:returns|override)\b)\w+\s*\()/

/** The start of a contract or an interface around its functions */
const CONTRACT = /\b(?:abstract\s+)?(?:contract|interface|library)\s+\w[^{};()]*\{/g

/** Functions as in Solidity, with or without that word, over as many lines as they take, without what they do */
const splitFunctions = (source: string): string[] => {
  const code = source.replace(/\/\*[^]*?\*\/|\/\/.*/g, ' ')
  const text = code.replace(CONTRACT, ';')
  const isWhole = text !== code
  const found = ['']
  let parentheses = 0
  let braces = 0
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (char === '{') braces++
    // One too many is of a contract, or of a function whose start is missing
    const isClosing = char === '}' && braces <= 1
    if (char === '}') braces = Math.max(0, braces - 1)
    if (char === '{' || char === '}' || braces > 0) {
      if (isClosing) found.push('')
      continue
    }
    if (char === '(') parentheses++
    if (char === ')') parentheses--
    const isEnd = char === ';' || (char === '\n' && NEXT_FUNCTION.test(text.slice(i + 1)))
    if (isEnd && parentheses === 0) found.push('')
    else found[found.length - 1] += char
  }
  const items = found.map((item) => item.replace(/\s+/g, ' ').trim()).filter(Boolean)
  // A contract also has variables, events and more
  return isWhole ? items.filter((item) => /^function\s/.test(item)) : items
}

/** Not called by a name. An old contract can have a function of such a name, but then with the word before it */
const NO_FUNCTION = /^(receive|fallback|constructor)\s*\(/

/** A contract's ABI as JSON, alone or in a compiler's output, or functions as in Solidity */
const parseFragments = (text: string): Fragment[] => {
  if (!/^[[{]/.test(text)) {
    return splitFunctions(text)
      .filter((item) => !NO_FUNCTION.test(item))
      .map((item) => Fragment.from(/^function\s/.test(item) ? item : `function ${item}`))
  }
  const json = JSON.parse(text)
  const items = Array.isArray(json) ? json : json.abi ?? [json]
  return items.filter(({ type }: { type?: string }) => type === 'function').map((item: any) => Fragment.from(item))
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

/** Whether `text` says for sure which function takes ETH. Who types one from memory leaves out `payable` */
export const isPayableKnown = (text: string): boolean => /^\s*[[{]/.test(text)

/** The functions in `text` that can change something, which are those a transaction is for. Throws what to tell the user */
export const parseFunctions = (text: string): FunctionFragment[] => {
  const trimmed = text.trim()
  if (!trimmed) return []

  let fragments: Fragment[]
  try {
    fragments = parseFragments(trimmed)
  } catch {
    throw new Error('Neither an ABI in JSON nor a function such as transfer(address to, uint256 value)')
  }
  const functions = fragments.filter((item): item is FunctionFragment => FunctionFragment.isFunctionFragment(item))
  const changing = functions.filter(({ constant }) => !constant)
  if (!changing.length) throw new Error('There is no function in it that changes anything')
  const unknown = changing.flatMap(({ inputs }) => inputs.flatMap(getUnknownTypes))[0]
  if (unknown) throw new Error(`${unknown} is no type of an ABI: a contract is an address, an enum a uint8`)
  return changing.filter((item, i) => changing.findIndex((other) => other.format() === item.format()) === i)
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
