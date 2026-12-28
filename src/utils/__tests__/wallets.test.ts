import { hexZeroPad } from 'ethers/lib/utils'
import type { Web3Provider } from '@ethersproject/providers'

import * as web3 from '@/hooks/wallets/web3'
import { isSmartContractWallet } from '@/utils/wallets'

describe('wallets', () => {
  describe('isSmartContractWallet', () => {
    const getCodeMock = jest.fn()

    beforeEach(() => {
      // Clear memoization cache
      isSmartContractWallet.cache.clear?.()

      jest.clearAllMocks()

      jest.spyOn(web3, 'getWeb3ReadOnly').mockImplementation(() => {
        return {
          getCode: getCodeMock,
        } as unknown as Web3Provider
      })
    })

    it('should should only call the provider once per address on a chain', async () => {
      for await (const _ of Array.from({ length: 10 })) {
        await isSmartContractWallet('1', hexZeroPad('0x1', 20))
      }

      expect(getCodeMock).toHaveBeenCalledTimes(1)
    })

    it('should not memoize different addresses on the same chain', async () => {
      const chainId = '1'

      await isSmartContractWallet(chainId, hexZeroPad('0x1', 20))
      await isSmartContractWallet(chainId, hexZeroPad('0x2', 20))

      expect(getCodeMock).toHaveBeenCalledTimes(2)
    })

    it('should not memoize the same address on difference chains', async () => {
      for await (const i of Array.from({ length: 10 }, (_, i) => i + 1)) {
        await isSmartContractWallet(i.toString(), hexZeroPad('0x1', 20))
      }

      expect(getCodeMock).toHaveBeenCalledTimes(10)
    })

    it('asks again after a failure', async () => {
      getCodeMock.mockRejectedValueOnce(new Error('timeout'))
      await expect(isSmartContractWallet('1', hexZeroPad('0x1', 20))).rejects.toThrow('timeout')
      getCodeMock.mockResolvedValueOnce('0x')
      await expect(isSmartContractWallet('1', hexZeroPad('0x1', 20))).resolves.toBe(false)
    })

    it('knows an account with a key by its code too', async () => {
      const codes = ['0x', `0xef0100${'ab'.repeat(20)}`, '0x6080', `0xef0100${'ab'.repeat(21)}`]
      const isContract = codes.map((code, i) => {
        getCodeMock.mockResolvedValueOnce(code)
        return isSmartContractWallet('1', hexZeroPad(`0x${i + 1}`, 20))
      })
      await expect(Promise.all(isContract)).resolves.toEqual([false, false, true, true])
    })
  })
})
