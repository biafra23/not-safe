/** The data as 32-byte words, or none if it is anything else */
const toWords = (data: string): bigint[] => {
  const hex = data.slice(2)
  if (!hex || hex.length % 64) return []
  return (hex.match(/.{64}/g) ?? []).map((word) => BigInt(`0x${word}`))
}

const pad = (value: string) => value.toLowerCase().replace(/^0x/, '').padStart(64, '0')

/** The calldata of the few functions that are asked of a token */
export const CALLS = {
  name: '0x06fdde03',
  symbol: '0x95d89b41',
  decimals: '0x313ce567',
  balanceOf: (owner: string) => `0x70a08231${pad(owner)}`,
  /** Of ERC-721 */
  ownerOf: (tokenId: bigint) => `0x6352211e${pad(tokenId.toString(16))}`,
  /** Of ERC-721, and optional there */
  tokenOfOwnerByIndex: (owner: string, index: number) => `0x2f745c59${pad(owner)}${pad(index.toString(16))}`,
  /** Of ERC-1155 */
  balanceOfId: (owner: string, tokenId: bigint) => `0x00fdd58e${pad(owner)}${pad(tokenId.toString(16))}`,
}

export const decodeUint = (output: string): bigint | undefined => toWords(output)[0]

export const decodeAddress = (output: string): string | undefined => {
  const word = decodeUint(output)
  return word === undefined ? undefined : `0x${word.toString(16).padStart(40, '0').slice(-40)}`
}

const MAX_TEXT = 64

/**
 * A `string`, or a `bytes32` as some old tokens answer. Undefined for what is no short, printable text: characters
 * that are not seen or that turn the text around can make one token look like another.
 */
export const decodeText = (output: string): string | undefined => {
  const words = toWords(output)
  const hex = output.slice(2)
  let bytes: string | undefined
  if (words.length === 1) {
    bytes = hex.replace(/(00)+$/, '')
  } else if (words.length > 2 && words[0] === BigInt(32) && words[1] <= BigInt(MAX_TEXT * 4)) {
    bytes = hex.slice(128, 128 + Number(words[1]) * 2)
  }
  if (!bytes || bytes.length % 2) return

  try {
    const text = decodeURIComponent(bytes.replace(/../g, '%$&')).trim()
    if (text && text.length <= MAX_TEXT && !/[\p{C}\p{Zl}\p{Zp}]/u.test(text)) return text
  } catch {
    // Not UTF-8
  }
}
