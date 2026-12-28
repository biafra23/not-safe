import type { SafeTransaction } from '@safe-global/safe-core-sdk-types'
import type { SafeInfo } from '@safe-global/safe-gateway-typescript-sdk'
import * as safeInfo from '@/hooks/loadables/useLoadSafeInfo'
import * as init from '@/hooks/coreSDK/useInitSafeCoreSDK'
import * as web3 from '@/hooks/wallets/web3'
import { READ_ONLY_MESSAGE } from '@/services/ethswarm'
import { ClosedError, DroppedError } from '@/services/ethswarm/errors'
import { SwarmProvider } from '@/services/ethswarm/provider'
import { setSwarmStatus, setUpdateNow } from '@/services/ethswarm/status'
import * as signing from '@/services/ethswarm/signing'
import * as sdk from '../sdk'
import { assertCurrentSafe, findRecentState, LOOK_DELAY, LOOK_LIMIT } from '../swarmCheck'

const ADDRESS = '0x0000000000000000000000000000000000000001'
const shown = {
  ...{ address: { value: ADDRESS }, chainId: '1', nonce: 7, threshold: 1, version: '1.3.0' },
  ...{ owners: [{ value: ADDRESS }], modules: [], guard: null, fallbackHandler: null },
  implementation: { value: ADDRESS },
} as unknown as SafeInfo
const tx = (nonce: number) => ({ data: { nonce } } as SafeTransaction)

describe('assertCurrentSafe', () => {
  const now = () => Math.floor(Date.now() / 1000)
  let base = { blockHash: '0x1', timestamp: now() }
  const getSafeInfo = jest.spyOn(safeInfo, 'getSafeInfo')
  const simulate = jest.spyOn(signing, 'simulate')

  beforeEach(() => {
    process.env.NEXT_PUBLIC_SWARM_SIGNING = 'true'
    base = { blockHash: '0x1', timestamp: now() }
    const provider = Object.create(SwarmProvider.prototype, { base: { get: () => base } })
    jest.spyOn(web3, 'getWeb3ReadOnly').mockReturnValue(provider)
    jest.spyOn(init, 'getSafeImplementation').mockResolvedValue(`0x${ADDRESS.slice(2).padStart(64, '0')}`)
    jest.spyOn(sdk, 'getAndValidateSafeSDK').mockReturnValue({} as any)
    getSafeInfo.mockReset().mockResolvedValue(shown)
    simulate.mockReset().mockResolvedValue({ result: 'passes' })
    setUpdateNow(undefined)
    setSwarmStatus(undefined)
  })
  afterEach(() => {
    jest.useRealTimers()
  })
  afterAll(() => {
    delete process.env.NEXT_PUBLIC_SWARM_SIGNING
    setUpdateNow(undefined)
    jest.restoreAllMocks()
  })

  it('asks for the newest block first', async () => {
    const update = jest.fn(async () => {
      base = { ...base, blockHash: '0x2' }
      getSafeInfo.mockResolvedValue({ ...shown, nonce: 8 })
      return true
    })
    setUpdateNow(() => update)
    await expect(assertCurrentSafe(shown, tx(7), true)).rejects.toThrow('nonce 7 is used up')
    await expect(assertCurrentSafe(shown, tx(8), true)).resolves.toBeUndefined()
    expect(update).toHaveBeenCalledTimes(2)
  })

  it('takes what is known where there is nothing newer, but not when it is old or dropped', async () => {
    setUpdateNow(() => async () => Promise.reject(new Error('timeout')))
    await expect(assertCurrentSafe(shown, tx(7), true)).resolves.toBeUndefined()
    setUpdateNow(() => async () => Promise.reject(new DroppedError()))
    await expect(assertCurrentSafe(shown, tx(7), false)).rejects.toThrow('not part of Ethereum')
  })

  /** Also lets the promises in between go on */
  const pass = async (ms: number) => {
    for (let passed = 0; passed < ms; passed += LOOK_DELAY) {
      jest.advanceTimersByTime(LOOK_DELAY)
      for (let i = 0; i < 30; i++) await Promise.resolve()
    }
  }
  const settle = (promise: Promise<unknown>) => {
    const seen: { value?: unknown; error?: Error } = {}
    promise.then(
      (value) => (seen.value = value ?? 'done'),
      (error) => (seen.error = error),
    )
    return seen
  }

  it('looks again while what is known is too old, and refuses after a while', async () => {
    jest.useFakeTimers()
    base.timestamp = now() - 301
    let looks = 0
    setUpdateNow(() => async () => {
      if (++looks === 3) base = { blockHash: '0x3', timestamp: now() }
      return true
    })
    const found = settle(assertCurrentSafe(shown, tx(7), false))
    await pass(3 * LOOK_DELAY)
    expect(found).toEqual({ value: 'done' })
    expect(looks).toBe(3)

    base.timestamp = now() - 301
    const refused = settle(assertCurrentSafe(shown, tx(7), false))
    await pass(LOOK_LIMIT)
    expect(refused.error?.message).toMatch(/^Nothing was signed: .* minutes old\.$/)
  })

  it('does not wait for ever for an answer that never comes', async () => {
    jest.useFakeTimers()
    base.timestamp = now() - 301
    setUpdateNow(() => () => new Promise<boolean>(() => {}))
    const update = settle(assertCurrentSafe(shown, tx(7), false))
    await pass(LOOK_LIMIT)
    expect(update.error?.message).toContain('minutes old (Swarm did not answer in time)')

    base.timestamp = now()
    setUpdateNow(undefined)
    getSafeInfo.mockReturnValue(new Promise(() => {}))
    const read = settle(assertCurrentSafe(shown, tx(7), false))
    await pass(LOOK_LIMIT)
    expect(read.error?.message).toBe('Nothing was signed: Swarm did not answer in time.')
  })

  it('goes on with a new connection where the one before was given up', async () => {
    jest.useFakeTimers()
    const newer = web3.getWeb3ReadOnly()
    const older = Object.create(SwarmProvider.prototype, { base: { get: () => base } })
    jest.spyOn(web3, 'getWeb3ReadOnly').mockImplementation(() => connected)
    let connected: any = older
    getSafeInfo.mockImplementationOnce(async () => {
      connected = undefined
      throw new ClosedError()
    })
    const found = settle(assertCurrentSafe(shown, tx(7), false))
    await pass(2 * LOOK_DELAY)
    expect(found).toEqual({})
    connected = newer
    await pass(2 * LOOK_DELAY)
    expect(found).toEqual({ value: 'done' })
    expect(getSafeInfo).toHaveBeenCalledTimes(2)
  })

  it('says at once where nothing goes on by itself', async () => {
    jest.spyOn(web3, 'getWeb3ReadOnly').mockReturnValue(undefined)
    setSwarmStatus({ state: 'error', message: 'no node' })
    await expect(findRecentState()).rejects.toThrow('no node')
  })

  it('stops when the Safe is not as it was shown', async () => {
    getSafeInfo.mockResolvedValue({ ...shown, threshold: 2 })
    await expect(assertCurrentSafe(shown, tx(7), false)).rejects.toThrow('(threshold)')
  })

  it('stops where something of the Safe or of the simulation could not be read', async () => {
    getSafeInfo.mockRejectedValueOnce(new Error('Failed to fetch'))
    await expect(assertCurrentSafe(shown, tx(7), false)).rejects.toThrow('Failed to fetch')
    simulate.mockResolvedValueOnce({ result: 'unchecked', reason: 'Failed to fetch', isUnread: true })
    await expect(assertCurrentSafe(shown, tx(7), false)).rejects.toThrow('could not be tried out (Failed to fetch)')
    // The user has seen these
    simulate.mockResolvedValueOnce({ result: 'unchecked', reason: 'an old version' })
    await expect(assertCurrentSafe(shown, tx(7), false)).resolves.toBeUndefined()
  })

  it('takes nothing of two blocks', async () => {
    getSafeInfo.mockImplementationOnce(async () => {
      base = { ...base, blockHash: '0x2' }
      return { ...shown, threshold: 2 }
    })
    await expect(assertCurrentSafe(shown, tx(7), false)).resolves.toBeUndefined()
    expect(getSafeInfo).toHaveBeenCalledTimes(2)
  })

  it('is about mainnet only, and refuses all there in a read-only build', async () => {
    delete process.env.NEXT_PUBLIC_SWARM_SIGNING
    await expect(assertCurrentSafe(shown, tx(7), false)).rejects.toThrow(READ_ONLY_MESSAGE)
    await expect(assertCurrentSafe({ ...shown, chainId: '100' }, tx(1), true)).resolves.toBeUndefined()
    expect(getSafeInfo).not.toHaveBeenCalled()
  })
})
