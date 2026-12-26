import { Contract } from 'ethers'
import { getAllModules } from '../useLoadSafeInfo'

jest.mock('ethers', () => ({ ...jest.requireActual('ethers'), Contract: jest.fn() }))

const address = (n: number) => `0x${n.toString(16).padStart(40, '0')}`

describe('getAllModules', () => {
  const setup = (count: number, version = '1.3.0') => {
    const all = Array.from({ length: count }, (_, i) => address(i + 1))
    // As the contract: what follows `start`
    const getModulesPaginated = jest.fn(async (start: string, size: number) => {
      const from = all.indexOf(start) + 1
      return { array: Object.freeze(all.slice(from, from + size)) }
    })
    ;(Contract as unknown as jest.Mock).mockImplementation(() => ({ getModulesPaginated }))
    const sdk = {
      // Frozen, as ethers gives them
      getModules: async () => Object.freeze(version === '1.0.0' ? [...all] : all.slice(0, 10)),
      getContractVersion: async () => version,
      getAddress: async () => address(999),
      getEthAdapter: () => ({ getProvider: () => ({}) }),
    }
    return { all, getModulesPaginated, read: () => getAllModules(sdk as any) }
  }

  it.each([0, 3, 10, 11, 20, 25])('gives all of %d modules', async (count) => {
    const { all, read } = setup(count)
    expect(await read()).toEqual(all)
  })

  it('fails for a contract that never comes to an end', async () => {
    const { read, getModulesPaginated } = setup(10)
    const page = Array.from({ length: 10 }, (_, i) => address(i + 1))
    getModulesPaginated.mockImplementation(async () => ({ array: page }))
    await expect(read()).rejects.toThrow('as a Safe does')
    expect(getModulesPaginated).toHaveBeenCalledTimes(1)

    let next = 100
    getModulesPaginated.mockImplementation(async () => ({ array: page.map(() => address(next++)) }))
    await expect(read()).rejects.toThrow('as a Safe does')
  })

  it('asks a contract without pages for none', async () => {
    const { all, read, getModulesPaginated } = setup(10, '1.0.0')
    expect(await read()).toEqual(all)
    expect(getModulesPaginated).not.toHaveBeenCalled()
  })
})
