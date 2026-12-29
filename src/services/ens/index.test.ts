import { constants } from 'ethers'
import { type JsonRpcProvider } from '@ethersproject/providers'
import { resolveName, lookupAddress, isDomain } from '.'
import { OLD_ADDRESS, SwarmProvider } from '@/services/ethswarm/provider'
import { logError } from '../exceptions'

// mock rpcProvider
const rpcProvider = {
  resolveName: jest.fn(() => Promise.resolve('0x0000000000000000000000000000000000000000')),
  lookupAddress: jest.fn(() => Promise.resolve('safe.eth')),
  getNetwork: jest.fn(() => Promise.resolve({ chainId: 1 })),
} as unknown as JsonRpcProvider

const badRpcProvider = {
  resolveName: jest.fn(() => Promise.reject(new Error('bad resolveName'))),
  lookupAddress: jest.fn(() => Promise.reject(new Error('bad lookupAddress'))),
  getNetwork: jest.fn(() => Promise.resolve({ chainId: 1 })),
} as unknown as JsonRpcProvider

// mock logError
jest.mock('../exceptions', () => ({
  logError: jest.fn(),
}))

jest.mock('./custom', () => ({
  customResolveName: jest.fn(() => Promise.resolve('0x0000001111111111111111111111111111111111')),
}))

describe('domains', () => {
  describe('isDomain', () => {
    it('should check the domain format', async () => {
      expect(isDomain('safe.eth')).toBe(true)
      expect(isDomain('safe.com')).toBe(true)
      expect(isDomain('test.safe.xyz')).toBe(true)
      expect(isDomain('safe.')).toBe(false)
      expect(isDomain('0x123')).toBe(false)
    })
  })

  describe('resolveName', () => {
    it('should resolve names', async () => {
      ;(rpcProvider.resolveName as jest.Mock).mockResolvedValueOnce(`0x${'1'.repeat(40)}`)
      expect(await resolveName(rpcProvider, 'test.eth')).toEqual({ address: `0x${'1'.repeat(40)}` })
    })

    it('should find none where none is set or it was cleared', async () => {
      expect(await resolveName(rpcProvider, 'test.eth')).toBeUndefined()
      ;(rpcProvider.resolveName as jest.Mock).mockResolvedValueOnce(null)
      expect(await resolveName(rpcProvider, 'test.eth')).toBeUndefined()
    })

    it('should show the reason of an error and never its request', async () => {
      const error = Object.assign(new Error('missing response (url="https://rpc.example/key")'), {
        reason: 'missing response',
      })
      ;(rpcProvider.resolveName as jest.Mock).mockRejectedValueOnce(error)
      await expect(resolveName(rpcProvider, 'test.eth')).rejects.toThrow(/^missing response$/)
      ;(rpcProvider.resolveName as jest.Mock).mockRejectedValueOnce(new Error('fetch https://rpc.example/key failed'))
      await expect(resolveName(rpcProvider, 'test.eth')).rejects.toThrow('the network did not answer as expected')
    })

    it('should not log that a newer state is waited for', async () => {
      const provider = Object.create(SwarmProvider.prototype)
      const error = Object.assign(new Error('old'), { name: OLD_ADDRESS })
      provider.findAddress = () => Promise.reject(error)
      ;(logError as jest.Mock).mockClear()
      await expect(resolveName(provider, 'test.eth')).rejects.toBe(error)
      expect(logError).not.toHaveBeenCalled()
    })

    it('should give the block with an address from Swarm', async () => {
      const provider = Object.create(SwarmProvider.prototype)
      const found = { address: '0x1' as string | null, block: 7, timestamp: 8 }
      provider.findAddress = async () => found
      expect(await resolveName(provider, 'test.eth')).toEqual(found)
      for (const address of [null, constants.AddressZero]) {
        found.address = address
        expect(await resolveName(provider, 'test.eth')).toBeUndefined()
      }
    })

    it('should fail and log on error', async () => {
      await expect(resolveName(badRpcProvider, 'safe.eth')).rejects.toThrow('bad resolveName')
      expect(logError).toHaveBeenCalledWith('101: Failed to resolve the address', 'bad resolveName')
    })

    it('should look up names on Sepolia', async () => {
      // mock rpcProvider
      const rpcProvider = {
        getNetwork: jest.fn(() => Promise.resolve({ chainId: 11155111 })),
      } as unknown as JsonRpcProvider

      expect(await resolveName(rpcProvider, 'sepolia.eth')).toEqual({
        address: '0x0000001111111111111111111111111111111111',
      })
    })
  })

  describe('lookupAddress', () => {
    it('look up addresses', async () => {
      expect(await lookupAddress(rpcProvider, '0x0000000000000000000000000000000000000000')).toBe('safe.eth')
    })

    it('should log an error if lookup fails', async () => {
      const name = await lookupAddress(badRpcProvider, '0x0000000000000000000000000000000000000000')
      expect(name).toBe(undefined)
      expect(logError).toHaveBeenCalledWith('101: Failed to resolve the address', 'bad lookupAddress')
    })
  })
})
