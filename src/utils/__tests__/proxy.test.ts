import { constants } from 'ethers'
import { defaultAbiCoder, getAddress, hexZeroPad, id } from 'ethers/lib/utils'
import type { Provider } from '@ethersproject/providers'
import { JsonRpcProvider } from '@ethersproject/providers'
import { readFunctions } from '../contract-call'
import { getNewImplementation, getUpgradeCall, readProxy } from '../proxy'

const address = (n: number) => getAddress(hexZeroPad(`0x${n.toString(16)}`, 20))
const [PROXY, IMPLEMENTATION, ADMIN, SAFE, OTHER] = [1, 2, 3, 4, 5].map((n) => address(0xa0 + n))
const IMPLEMENTATION_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc'

const setup = ({
  implementation = IMPLEMENTATION,
  admin = constants.AddressZero,
  code = '0x',
  owner = '',
  version = '',
}) => {
  const provider = new JsonRpcProvider()
  jest.spyOn(provider, 'getStorageAt').mockImplementation(async (_, slot) => {
    return hexZeroPad(slot === IMPLEMENTATION_SLOT ? implementation : admin, 32)
  })
  jest.spyOn(provider, 'getCode').mockResolvedValue(code)
  jest.spyOn(provider, 'call').mockImplementation(async (tx) => {
    const to = await tx.to
    const data = String(await tx.data)
    if (data === id('owner()').slice(0, 10) && owner && to === admin)
      return defaultAbiCoder.encode(['address'], [owner])
    if (data === id('UPGRADE_INTERFACE_VERSION()').slice(0, 10) && version) {
      return defaultAbiCoder.encode(['string'], [version])
    }
    return '0x'
  })
  return provider as Provider
}

describe('readProxy', () => {
  it('knows what is no proxy', async () => {
    expect(await readProxy(setup({ implementation: constants.AddressZero }), PROXY)).toBeUndefined()
  })

  it('upgrades a proxy whose code decides who may', async () => {
    const proxy = (await readProxy(setup({}), PROXY))!
    expect(proxy).toEqual({ implementation: IMPLEMENTATION, isWithCallOnly: false })
    expect(getUpgradeCall(PROXY, SAFE, proxy)).toMatchObject({ to: PROXY, args: [], isAllowed: undefined })
    expect(getUpgradeCall(PROXY, SAFE, proxy).functions).toHaveLength(2)

    // Its functions since version 5
    const newer = (await readProxy(setup({ version: '5.0.0' }), PROXY))!
    expect(getUpgradeCall(PROXY, SAFE, newer).functions).toEqual([expect.stringContaining('upgradeToAndCall(')])
  })

  it('upgrades through a ProxyAdmin, and says whether the Safe owns it', async () => {
    const proxy = (await readProxy(setup({ admin: ADMIN, code: '0x60', owner: SAFE }), PROXY))!
    expect(proxy).toMatchObject({ admin: ADMIN, adminOwner: SAFE })
    expect(getUpgradeCall(PROXY, SAFE, proxy)).toMatchObject({
      to: ADMIN,
      functions: [expect.stringContaining('upgrade('), expect.stringContaining('upgradeAndCall(')],
      args: [PROXY],
      isAllowed: true,
    })
    expect(getUpgradeCall(PROXY, OTHER, proxy).isAllowed).toBe(false)
  })

  it('gives no advice when something could not be asked', async () => {
    const provider = setup({ admin: ADMIN, code: '0x60', owner: SAFE })
    jest.spyOn(provider, 'call').mockRejectedValue(Object.assign(new Error('timeout'), { code: 'TIMEOUT' }))
    await expect(readProxy(provider, PROXY)).rejects.toThrow('timeout')
  })

  it('tells a call that the contract refused from one that the node did not answer', async () => {
    const answer = (error: object) => {
      const provider = setup({ admin: ADMIN, code: '0x60' }) as JsonRpcProvider
      jest.spyOn(provider, 'call').mockRestore()
      jest.spyOn(provider, 'detectNetwork').mockResolvedValue({ chainId: 1, name: 'homestead' })
      jest.spyOn(provider, 'send').mockRejectedValue(Object.assign(new Error((error as Error).message), error))
      return readProxy(provider, PROXY)
    }
    await expect(answer({ code: -32005, message: 'rate limited' })).rejects.toThrow(/^rate limited$/)
    await expect(answer({ code: -32000, message: 'a record is missing' })).rejects.toThrow(/^a record is missing$/)
    await expect(answer({ code: -32000, message: 'invalid opcode' })).rejects.toThrow('invalid opcode')
    const parity = { code: -32015, message: 'VM execution error.', data: 'Reverted 0x' }
    await expect(answer(parity)).resolves.toMatchObject({ adminOwner: undefined })
    await expect(answer({ code: 3, message: 'execution reverted' })).resolves.toMatchObject({ adminOwner: undefined })
  })

  it('upgrades directly where the Safe itself is the admin', async () => {
    const proxy = (await readProxy(setup({ admin: SAFE, code: '0x60' }), PROXY))!
    expect(getUpgradeCall(PROXY, SAFE, proxy)).toMatchObject({ to: PROXY, isAllowed: true })
    expect(getUpgradeCall(PROXY, OTHER, proxy)).toMatchObject({ to: PROXY, isAllowed: false })
  })
})

describe('getNewImplementation', () => {
  it('finds it in each kind of upgrade, and in nothing else', () => {
    const find = (text: string) => getNewImplementation(readFunctions(text).functions[0], [PROXY, IMPLEMENTATION])
    expect(find('upgradeTo(address a)')).toBe(PROXY)
    expect(find('upgradeAndCall(address proxy, address b, bytes c)')).toBe(IMPLEMENTATION)
    expect(find('transfer(address a, uint256 b)')).toBeUndefined()
  })
})
