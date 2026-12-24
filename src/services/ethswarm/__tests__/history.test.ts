import type { SafeTransactionData } from '@safe-global/safe-core-sdk-types'
import { constants, Wallet } from 'ethers'
import {
  arrayify,
  defaultAbiCoder,
  getAddress,
  hexConcat,
  hexlify,
  hexZeroPad,
  id,
  joinSignature,
} from 'ethers/lib/utils'
import { Safe__factory } from '@/types/contracts/factories/@safe-global/safe-deployments/dist/assets/v1.4.1'
import { findNonce, findSafeCalls, getConfirmations, hashSafeTx } from '../history'

const SAFE = getAddress('0x0da0c3e52c977ed3cbc641ff02dd271c3ed55afe')
const safe = { address: SAFE, version: '1.4.1', chainId: '1' }

const safeTx = (value: number): Omit<SafeTransactionData, 'nonce'> => ({
  to: hexZeroPad('0x99', 20),
  value: value.toString(),
  data: '0x',
  operation: 0,
  safeTxGas: 0 as any,
  baseGas: 0 as any,
  gasPrice: 0 as any,
  gasToken: constants.AddressZero,
  refundReceiver: constants.AddressZero,
})

describe('hashSafeTx', () => {
  // The hash is computed here as the contract does it, from the EIP-712 definition
  it.each([
    ['1.4.1', true],
    ['1.3.0+L2', true],
    ['1.2.0', false],
    ['1.1.1', false],
  ])('hashes as version %s does', (version, hasChainId) => {
    const { keccak256, solidityPack } = jest.requireActual('ethers/lib/utils')
    const domain = hasChainId
      ? defaultAbiCoder.encode(
          ['bytes32', 'uint256', 'address'],
          [id('EIP712Domain(uint256 chainId,address verifyingContract)'), 1, SAFE],
        )
      : defaultAbiCoder.encode(['bytes32', 'address'], [id('EIP712Domain(address verifyingContract)'), SAFE])
    const tx = safeTx(5)
    const struct = defaultAbiCoder.encode(
      [
        ...['bytes32', 'address', 'uint256', 'bytes32', 'uint8', 'uint256', 'uint256', 'uint256'],
        ...['address', 'address', 'uint256'],
      ],
      [
        id(
          'SafeTx(address to,uint256 value,bytes data,uint8 operation,uint256 safeTxGas,uint256 baseGas,uint256 gasPrice,address gasToken,address refundReceiver,uint256 nonce)',
        ),
        ...[tx.to, tx.value, keccak256('0x'), 0, 0, 0, 0, tx.gasToken, tx.refundReceiver, 7],
      ],
    )
    const expected = keccak256(
      solidityPack(['bytes2', 'bytes32', 'bytes32'], ['0x1901', keccak256(domain), keccak256(struct)]),
    )

    expect(hashSafeTx({ ...safe, version }, { ...tx, nonce: 7 })).toBe(expected)
  })
})

describe('findNonce', () => {
  const hash = hashSafeTx(safe, { ...safeTx(1), nonce: 20 })

  it('finds the nonce at and around the expected one', () => {
    expect(findNonce(safe, safeTx(1), hash, 20)).toBe(20)
    expect(findNonce(safe, safeTx(1), hash, 23)).toBe(20)
    expect(findNonce(safe, safeTx(1), hash, 18)).toBe(20)
  })

  it('finds none for data that does not belong to the hash', () => {
    expect(findNonce(safe, safeTx(2), hash, 20)).toBeUndefined()
  })
})

describe('findSafeCalls', () => {
  const iface = Safe__factory.createInterface()
  const encode = ({ to, value, data, operation }: Omit<SafeTransactionData, 'nonce'>) =>
    iface.encodeFunctionData('execTransaction', [
      ...([to, value, data, operation, 1, 2, 3, constants.AddressZero, constants.AddressZero, '0x1234'] as const),
    ])

  it('finds the call in a direct call of the Safe', () => {
    const [call, ...others] = findSafeCalls(encode(safeTx(5)))
    expect(others).toHaveLength(0)
    expect(call.signatures).toBe('0x1234')
    expect(call.tx).toEqual({ ...safeTx(5), to: getAddress(safeTx(5).to), safeTxGas: '1', baseGas: '2', gasPrice: '3' })
  })

  it('finds the calls within one another, and in the data of another contract', () => {
    const inner = encode(safeTx(1))
    const outer = encode({ ...safeTx(0), data: inner })
    const wrapped = hexConcat(['0x11223344', defaultAbiCoder.encode(['bytes[]'], [[outer]])])
    expect(findSafeCalls(wrapped).map(({ tx }) => tx.value)).toEqual(['0', '1'])
  })

  it('finds none where the selector is only part of other data', () => {
    expect(findSafeCalls('0x116a7612022233')).toEqual([])
    expect(findSafeCalls('0x')).toEqual([])
  })
})

describe('getConfirmations', () => {
  const hash = id('a transaction')
  const wallets = ['0x01', '0x02', '0x03', '0x04']
    .map((key) => new Wallet(hexZeroPad(key, 32)))
    .sort((a, b) => (a.address.toLowerCase() < b.address.toLowerCase() ? -1 : 1))

  const named = (address: string, v: string, place = 0) =>
    hexConcat([hexZeroPad(address, 32), hexZeroPad(hexlify(place), 32), v])

  it('recovers signers of the hash and of the message, and reads approvals and contracts', async () => {
    const signed = joinSignature(wallets[0]._signingKey().signDigest(hash))
    const message = await wallets[1].signMessage(arrayify(hash))
    const ethSign = message.slice(0, -2) + (parseInt(message.slice(-2), 16) + 4).toString(16)
    const signatures = hexConcat([
      ...[signed, ethSign, named(wallets[2].address, '0x01'), named(wallets[3].address, '0x00', 4 * 65)],
      // The data of the contract's signature: its length, then the bytes
      ...[hexZeroPad('0x41', 32), hexZeroPad('0x07', 65)],
    ])

    const confirmations = getConfirmations(hash, signatures)
    expect(confirmations.map(({ signer }) => signer)).toEqual(wallets.map(({ address }) => address))
    expect(confirmations.map(({ signature }) => !!signature)).toEqual([true, true, false, false])
  })

  it('takes nothing of the data of a contract signature for another one', () => {
    // An address that sorts after the contract, where the next signature would be
    const inner = named('0xffffffffffffffffffffffffffffffffffffffff', '0x01')
    const [{ address }] = wallets
    const read = (place: number) => getConfirmations(hash, hexConcat([named(address, '0x00', place), inner]))
    expect(read(65).map(({ signer }) => signer)).toEqual([address])
    expect(read(130)).toHaveLength(2)
  })

  it('has none for no signatures, or for what is no signature', () => {
    expect(getConfirmations(hash, '0x')).toEqual([])
    expect(getConfirmations(hash, hexConcat([hexZeroPad('0x00', 64), '0x1b']))).toEqual([])
  })
})
