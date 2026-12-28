import type { SafeInfo } from '@safe-global/safe-gateway-typescript-sdk'
import type { SafeTransactionData } from '@safe-global/safe-core-sdk-types'
import { getSimulateTxAccessorDeployment } from '@safe-global/safe-deployments'
import { BigNumber, constants } from 'ethers'
import { defaultAbiCoder, hexDataLength, hexDataSlice, Interface } from 'ethers/lib/utils'
import semverSatisfies from 'semver/functions/satisfies'
import type { SwarmBase } from './client'
import type { SwarmProvider } from './provider'
import { FINAL_FOR_CALL, REVERTED, type SwarmReadError } from './reader'

/** Nothing is signed by a state older than this, in seconds */
export const MAX_AGE = 5 * 60

/** Why the state is no basis to sign anything by, if so */
export const getStaleReason = ({ timestamp, snapshotReason }: SwarmBase, now = Date.now()): string | undefined => {
  if (snapshotReason) return `Swarm gives only an older state of the Safe, because ${snapshotReason}`
  const minutes = Math.floor((now / 1000 - timestamp) / 60)
  return minutes * 60 >= MAX_AGE ? `the state of the Safe on this page is ${minutes} minutes old` : undefined
}

const toKey = (values: Array<{ value: string }> | null | undefined) =>
  (values ?? [])
    .map(({ value }) => value.toLowerCase())
    .sort()
    .join()

/** What is no longer as it was shown. The nonce is another matter: see `getNonceProblem` */
export const getChanges = (shown: SafeInfo, now: SafeInfo): string[] => {
  const one = (value: SafeInfo['guard']) => toKey(value && [value])
  return [
    toKey(shown.owners) !== toKey(now.owners) && 'owners',
    shown.threshold !== now.threshold && 'threshold',
    toKey(shown.modules) !== toKey(now.modules) && 'modules',
    one(shown.guard) !== one(now.guard) && 'guard',
    one(shown.fallbackHandler) !== one(now.fallbackHandler) && 'fallback handler',
    (one(shown.implementation) !== one(now.implementation) || shown.version !== now.version) && 'contract version',
  ].filter((change): change is string => !!change)
}

export const getNonceProblem = (nonce: number, { nonce: next }: SafeInfo, isExecution: boolean): string | undefined => {
  if (nonce < next) return `nonce ${nonce} is used up: the Safe's next one is ${next}`
  if (isExecution && nonce > next) return `nonce ${next} has to be executed before ${nonce}`
}

export type Simulation = {
  /** `unchecked`: nothing is known, which is no good sign */
  result: 'passes' | 'fails' | 'unchecked'
  reason?: string
  /** Unchecked as something could not be read, which may do the next time */
  isUnread?: boolean
}

const SAFE = new Interface(['function simulateAndRevert(address target, bytes data)'])
const ACCESSOR = new Interface([
  'function simulate(address to, uint256 value, bytes data, uint8 operation) returns (uint256 estimate, bool success, bytes returnData)',
])
const ERROR = '0x08c379a0'

const getRevertReason = (data: string): string | undefined => {
  if (hexDataLength(data) < 4) return
  if (hexDataSlice(data, 0, 4) !== ERROR) return `error ${hexDataSlice(data, 0, 4)}`
  try {
    return defaultAbiCoder.decode(['string'], hexDataSlice(data, 4))[0]
  } catch {
    return
  }
}

type Call = Pick<SafeTransactionData, 'to' | 'value' | 'data' | 'operation'> &
  Partial<Pick<SafeTransactionData, 'safeTxGas' | 'gasPrice'>>

/**
 * Runs what the Safe would do, on the state from Swarm. From version 1.3.0 on the Safe can do so itself, with its
 * ETH and also for a delegate call; it undoes all of it at the end. An older one can only be named as the caller
 */
export const simulate = async (
  provider: SwarmProvider,
  { address, version, chainId, guard }: SafeInfo,
  { to, value, data, operation, safeTxGas = '0', gasPrice = '0' }: Call,
): Promise<Simulation> => {
  const safe = address.value
  let balance: BigNumber
  try {
    balance = await provider.getBalance(safe)
  } catch (error) {
    return { result: 'unchecked', reason: (error as Error).message, isUnread: true }
  }
  if (operation === 0 && balance.lt(value)) return { result: 'fails', reason: 'the Safe does not have as much ETH' }

  const [number] = (version ?? '').split('+')
  const reader = provider.forSimulations
  const call = async (tx: { from?: string; to: string; data: string }) => {
    try {
      return { output: (await reader.send('eth_call', [tx, 'latest'])) as string, isReverted: false }
    } catch (error) {
      const { code, data } = error as SwarmReadError
      if (code !== REVERTED) throw error
      return { output: typeof data === 'string' ? data : '0x', isReverted: true }
    }
  }
  /** The guard is asked only by the Safe's own execution */
  const passes = (): Simulation =>
    guard && guard.value !== constants.AddressZero
      ? { result: 'unchecked', reason: 'it works by itself, but the guard of the Safe can still refuse it' }
      : { result: 'passes' }
  const fails = (output: string): Simulation => ({ result: 'fails', reason: getRevertReason(output) })

  try {
    if (!semverSatisfies(number, '>=1.3.0')) {
      if (operation !== 0 || !BigNumber.from(value).isZero()) {
        return { result: 'unchecked', reason: `a Safe of version ${number} cannot simulate it` }
      }
      const { output, isReverted } = await call({ from: safe, to, data })
      return isReverted ? fails(output) : passes()
    }

    const accessor = getSimulateTxAccessorDeployment({ version: number, network: chainId })?.defaultAddress
    if (!accessor) return { result: 'unchecked', reason: `not known how for version ${number}` }
    const { output } = await call({
      to: safe,
      data: SAFE.encodeFunctionData('simulateAndRevert', [
        accessor,
        ACCESSOR.encodeFunctionData('simulate', [to, value, data, operation]),
      ]),
    })
    // Whether the accessor ran, the length of its answer, and the answer
    if (hexDataLength(output) < 64 || !BigNumber.from(hexDataSlice(output, 0, 32)).eq(1)) {
      return { result: 'unchecked', reason: 'the Safe did not simulate it' }
    }
    const { estimate, success, returnData } = ACCESSOR.decodeFunctionResult('simulate', hexDataSlice(output, 64))
    if (!success) return fails(returnData)
    // Only then is it a limit. Else the call gets all the gas there is
    if (BigNumber.from(gasPrice).gt(0) && estimate.gt(safeTxGas)) {
      return { result: 'fails', reason: `it takes ${estimate} gas, but its own limit (safeTxGas) is ${safeTxGas}` }
    }
    return passes()
  } catch (error) {
    const isUnread = !FINAL_FOR_CALL.includes((error as SwarmReadError).code)
    return { result: 'unchecked', reason: (error as Error).message, ...(isUnread && { isUnread }) }
  }
}
