import { TokenType } from '@safe-global/safe-gateway-typescript-sdk'
import type { FoundNft, FoundToken } from '@/services/ethswarm/tokenFinder'
import { addFoundTokens, type TokenItem } from '../useLoadBalances'
import { addFoundNfts } from '../useLoadCollectiblesBalance'

const A = '0x1000000000000000000000000000000000000001'
const B = '0x2000000000000000000000000000000000000002'

const token = (address: string, change: number, trust: FoundToken['trust']): FoundToken => ({
  address,
  symbol: 'ABC',
  name: 'Abc',
  decimals: 6,
  balance: BigInt(5),
  change: BigInt(change),
  trust,
})
const listed = (address: string): TokenItem => ({
  tokenInfo: { type: TokenType.ERC20, address, decimals: 6, logoUri: '', name: 'Mine', symbol: 'MINE' },
  balance: '5',
  fiatBalance: '',
  fiatConversion: '',
  custom: true,
})
const nft = (address: string, id: number, change: number, trust: FoundNft['trust']): FoundNft => ({
  address,
  symbol: 'ART',
  name: 'Art',
  type: 'erc721',
  tokenId: BigInt(id),
  balance: BigInt(1),
  change: BigInt(change),
  trust,
})

describe('addFoundTokens', () => {
  it('adds only trusted tokens', () => {
    const items = addFoundTokens([], [token(A, 2, 'used'), token(B, 0, 'unknown')])
    expect(items).toMatchObject([{ tokenInfo: { address: A, symbol: 'ABC' }, balance: '5', change: '2' }])
  })

  it('adds one that is on the token list, which the Safe got since the snapshot', () => {
    const items = addFoundTokens(
      [],
      [token(A, 0, 'unknown'), token(B, 0, 'unknown')],
      [A.toUpperCase().replace('X', 'x')],
    )
    expect(items.map(({ tokenInfo }) => tokenInfo.address)).toEqual([A])
  })

  it('keeps a token the user added, with its name, and shows its change', () => {
    const items = addFoundTokens([listed(A)], [token(A, -2, 'lookalike')])
    expect(items).toEqual([{ ...listed(A), change: '-2' }])
  })

  it('offers no hiding of a token that would come back', () => {
    expect(addFoundTokens([listed(A)], [token(A, 0, 'known')])).toMatchObject([{ custom: false }])
    expect(addFoundTokens([listed(A)], [token(A, 0, 'unknown')])).toMatchObject([{ custom: true }])
  })
})

describe('addFoundNfts', () => {
  const collection = { address: B, name: 'Mine', symbol: 'MINE' }

  it('adds the NFTs of trusted and of added collections that the Safe still has', () => {
    const found = [nft(A, 1, 0, 'used'), nft(A, 2, -1, 'used'), nft(B, 3, 0, 'unknown')]
    expect(addFoundNfts([], found, []).map(({ id }) => id)).toEqual(['1'])
    expect(addFoundNfts([], found, [collection]).map(({ id }) => id)).toEqual(['1', '3'])
  })

  it('leaves out a listed NFT that was sent on, and lists none twice', () => {
    const [first, second] = addFoundNfts([], [nft(B, 1, 0, 'used'), nft(B, 2, 0, 'used')], [])
    const items = addFoundNfts([first, second], [nft(B, 1, -1, 'used'), nft(B, 2, 0, 'used')], [collection])
    expect(items).toEqual([second])
  })
})
