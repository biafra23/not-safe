import { hexConcat, hexDataLength, hexZeroPad, Interface, solidityPack } from 'ethers/lib/utils'
import { decodeCall, splitMultiSend } from '../decodeCall'
import { getFunctionSignature } from '@/utils/hash-lookup'

jest.mock('@/utils/hash-lookup', () => ({ getFunctionSignature: jest.fn(async () => null) }))
const lookup = getFunctionSignature as jest.Mock

const TO = '0x0000000000000000000000000000000000000099'
const encode = (signature: string, args: unknown[]) => {
  const iface = new Interface([`function ${signature}`])
  return iface.encodeFunctionData(Object.values(iface.functions)[0], args)
}
const pack = (operation: number, to: string, value: number, data: string) =>
  solidityPack(['uint8', 'address', 'uint256', 'uint256', 'bytes'], [operation, to, value, hexDataLength(data), data])

describe('decodeCall', () => {
  beforeEach(() => lookup.mockClear())

  it('decodes token and Safe calls from the ABIs in the app', async () => {
    expect(await decodeCall(encode('transfer(address,uint256)', [TO, 5]))).toEqual({
      method: 'transfer',
      parameters: [
        { name: 'to', type: 'address', value: TO },
        { name: 'value', type: 'uint256', value: '5' },
      ],
    })
    expect(await decodeCall(encode('addOwnerWithThreshold(address,uint256)', [TO, 2]))).toMatchObject({
      method: 'addOwnerWithThreshold',
      parameters: [{ value: TO }, { value: '2' }],
    })
    expect(lookup).not.toHaveBeenCalled()
  })

  it('decodes a batch, and a batch in it, with the operation of each call', async () => {
    const multiSend = (...calls: string[]) => encode('multiSend(bytes)', [hexConcat(calls)])
    const transfer = encode('transfer(address,uint256)', [TO, 5])
    const inner = multiSend(pack(0, TO, 0, transfer))
    const decoded = await decodeCall(
      multiSend(pack(0, TO, 7, '0x'), pack(1, TO, 0, inner), pack(0, TO, 0, '0x12345678')),
    )

    const calls = decoded?.parameters?.[0].valueDecoded
    expect(calls).toMatchObject([
      { operation: 0, to: TO, value: '7', data: '0x', dataDecoded: undefined },
      { operation: 1, dataDecoded: { method: 'multiSend' } },
      { data: '0x12345678', dataDecoded: undefined },
    ])
    expect(calls?.[1].dataDecoded?.parameters?.[0].valueDecoded).toMatchObject([
      { dataDecoded: { method: 'transfer' } },
    ])
  })

  it('uses the signature database only where the data fits what it says', async () => {
    const data = encode('mint(address,uint256[])', [TO, [1, 2]])
    lookup.mockResolvedValue('mint(address,uint256[])')
    expect(await decodeCall(data)).toEqual({
      method: 'mint',
      parameters: [
        { name: 'param0', type: 'address', value: TO },
        { name: 'param1', type: 'uint256[]', value: ['1', '2'] },
      ],
    })
    expect(await decodeCall(hexConcat([data, '0x01']))).toBeUndefined()

    // An entry for another selector, or that is no signature
    lookup.mockResolvedValue('burn(uint256)')
    expect(await decodeCall(data)).toBeUndefined()
    lookup.mockResolvedValue('not a signature')
    expect(await decodeCall(data)).toBeUndefined()
    lookup.mockResolvedValue(null)
    expect(await decodeCall(data)).toBeUndefined()
  })

  it('has nothing for no data', async () => {
    expect(await decodeCall('0x')).toBeUndefined()
    expect(await decodeCall('0x1234')).toBeUndefined()
  })
})

describe('splitMultiSend', () => {
  it('refuses data that is cut off or claims more than there is', () => {
    const call = pack(0, TO, 0, '0x1234')
    expect(splitMultiSend(call)).toHaveLength(1)
    expect(splitMultiSend(call.slice(0, -2))).toBeUndefined()
    expect(splitMultiSend(hexConcat(['0x00', TO, hexZeroPad('0x00', 32), `0x${'ff'.repeat(32)}`]))).toBeUndefined()
  })
})
