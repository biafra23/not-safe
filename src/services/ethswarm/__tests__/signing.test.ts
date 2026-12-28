import type { SafeInfo } from '@safe-global/safe-gateway-typescript-sdk'
import { BigNumber } from 'ethers'
import { defaultAbiCoder, hexConcat, hexZeroPad, id } from 'ethers/lib/utils'
import type { SwarmBase } from '../client'
import type { SwarmProvider } from '../provider'
import { SwarmReadError } from '../reader'
import { getChanges, getNonceProblem, getStaleReason, simulate } from '../signing'

const address = (n: number) => ({ value: hexZeroPad(`0x${n.toString(16)}`, 20) })
const safe = {
  address: address(1),
  chainId: '1',
  version: '1.3.0',
  nonce: 7,
  threshold: 2,
  owners: [address(2), address(3)],
  modules: [],
  // As the SDK gives it for none
  guard: address(0),
  implementation: address(4),
  fallbackHandler: address(5),
} as unknown as SafeInfo

describe('getStaleReason', () => {
  it('takes no state that is old, or that something is missing after', () => {
    const base = { timestamp: 1000 } as SwarmBase
    expect(getStaleReason(base, 1299_000)).toBeUndefined()
    expect(getStaleReason(base, 1300_000)).toContain('5 minutes old')
    expect(getStaleReason({ ...base, snapshotReason: 'of a test' }, 1000_000)).toContain('because of a test')
  })
})

describe('getChanges', () => {
  it('names what is different, whatever the order and the case', () => {
    expect(getChanges(safe, { ...safe, nonce: 8, owners: [address(3), address(2)] })).toEqual([])
    expect(getChanges(safe, { ...safe, owners: [address(2)], threshold: 1 })).toEqual(['owners', 'threshold'])
    expect(getChanges(safe, { ...safe, modules: [address(9)], guard: address(8) })).toEqual(['modules', 'guard'])
    expect(getChanges(safe, { ...safe, implementation: address(8), fallbackHandler: null as any })).toEqual([
      'fallback handler',
      'contract version',
    ])
  })
})

describe('getNonceProblem', () => {
  it('signs for later, but executes only the next', () => {
    expect(getNonceProblem(6, safe, false)).toContain('used up')
    expect(getNonceProblem(7, safe, true)).toBeUndefined()
    expect(getNonceProblem(8, safe, false)).toBeUndefined()
    expect(getNonceProblem(8, safe, true)).toContain('before 8')
  })
})

describe('simulate', () => {
  const call = { to: address(6).value, value: '5', data: '0x1234', operation: 0 }
  const word = (n: number) => hexZeroPad(`0x${n.toString(16)}`, 32)
  /** What `simulateAndRevert` reverts with */
  const answer = (success: boolean, returnData = '0x', estimate = 50_000) => {
    const data = defaultAbiCoder.encode(['uint256', 'bool', 'bytes'], [estimate, success, returnData])
    return hexConcat([word(1), word((data.length - 2) / 2), data])
  }
  const setup = (outcome: string | Error, isReverted = true, balance = 10) => {
    const send = jest.fn(async (_method: string, _params: any[]) => {
      if (outcome instanceof Error) throw outcome
      if (isReverted) throw new SwarmReadError('execution reverted', 3, outcome)
      return outcome
    })
    const provider = { getBalance: async () => BigNumber.from(balance), forSimulations: { send } }
    return { send, provider: provider as unknown as SwarmProvider }
  }
  const reason = hexConcat([id('Error(string)').slice(0, 10), defaultAbiCoder.encode(['string'], ['no luck'])])

  it('lets the Safe itself do it, with its ETH', async () => {
    const { send, provider } = setup(answer(true))
    await expect(simulate(provider, safe, call)).resolves.toEqual({ result: 'passes' })
    const [{ to, data, from, value }] = send.mock.calls[0][1]
    expect({ to, from, value }).toEqual({ to: safe.address.value, from: undefined, value: undefined })
    expect(data.startsWith(id('simulateAndRevert(address,bytes)').slice(0, 10))).toBe(true)
  })

  it('says why it fails', async () => {
    await expect(simulate(setup(answer(false, reason)).provider, safe, call)).resolves.toEqual({
      ...{ result: 'fails', reason: 'no luck' },
    })
    await expect(simulate(setup(answer(false)).provider, safe, call)).resolves.toMatchObject({ result: 'fails' })
    const { provider, send } = setup(answer(true), true, 4)
    await expect(simulate(provider, safe, call)).resolves.toMatchObject({
      result: 'fails',
      reason: expect.stringContaining('ETH'),
    })
    expect(send).not.toHaveBeenCalled()
    const limited = { ...call, safeTxGas: '49999' }
    await expect(simulate(setup(answer(true)).provider, safe, limited)).resolves.toEqual({ result: 'passes' })
    await expect(simulate(setup(answer(true)).provider, safe, { ...limited, gasPrice: '1' })).resolves.toMatchObject({
      result: 'fails',
    })
  })

  it('never takes for a pass what it does not know', async () => {
    for (const { provider } of [
      setup(new SwarmReadError('not on this node', -32000)),
      setup(new Error('timeout')),
      setup('0x'),
      setup(hexConcat([word(0), word(0)])),
      setup(hexConcat([word(1), word(0)])),
    ]) {
      await expect(simulate(provider, safe, call)).resolves.toMatchObject({ result: 'unchecked' })
    }
    // A guard can refuse what works by itself, and nothing says how it goes on this version
    await expect(simulate(setup(answer(true)).provider, { ...safe, guard: address(8) }, call)).resolves.toMatchObject({
      result: 'unchecked',
    })
    await expect(simulate(setup(answer(true)).provider, { ...safe, version: '1.9.0' }, call)).resolves.toMatchObject({
      result: 'unchecked',
    })
  })

  it('says where something could not be read, which is not what the contract says', async () => {
    const isUnread = async (output: Error) => (await simulate(setup(output).provider, safe, call)).isUnread
    expect(await isUnread(new Error('Failed to fetch'))).toBe(true)
    expect(await isUnread(new SwarmReadError('missing', -32001))).toBe(true)
    // At this block it stays so
    expect(await isUnread(new SwarmReadError('it halts', -32000))).toBeUndefined()
    const { provider } = setup('0x')
    provider.getBalance = async () => Promise.reject(new Error('Failed to fetch'))
    await expect(simulate(provider, safe, call)).resolves.toMatchObject({ result: 'unchecked', isUnread: true })
  })

  it('calls for an older Safe, but only where that is the same', async () => {
    const old = { ...safe, version: '1.1.1' } as SafeInfo
    const { send, provider } = setup('0x', false)
    await expect(simulate(provider, old, call)).resolves.toMatchObject({ result: 'unchecked' })
    await expect(simulate(provider, old, { ...call, value: '0', operation: 1 })).resolves.toMatchObject({
      result: 'unchecked',
    })
    expect(send).not.toHaveBeenCalled()
    await expect(simulate(provider, old, { ...call, value: '0' })).resolves.toEqual({ result: 'passes' })
    expect(send.mock.calls[0][1][0]).toEqual({ from: safe.address.value, to: call.to, data: call.data })
    await expect(simulate(setup(reason).provider, old, { ...call, value: '0' })).resolves.toEqual({
      ...{ result: 'fails', reason: 'no luck' },
    })
  })
})
