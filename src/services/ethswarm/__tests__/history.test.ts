import type { Provider } from '@ethersproject/providers'
import type { SafeTransactionData } from '@safe-global/safe-core-sdk-types'
import { constants } from 'ethers'
import { defaultAbiCoder, getAddress, hexZeroPad, id } from 'ethers/lib/utils'
import { getSwarmTxHistory } from '@/hooks/loadables/useLoadTxHistory'
import { Safe__factory } from '@/types/contracts/factories/@safe-global/safe-deployments/dist/assets/v1.4.1'
import {
  SAFE_RECEIVED,
  EXECUTION_FAILURE,
  EXECUTION_SUCCESS,
  findNonce,
  getNewestExecutionLogs,
  hashSafeTx,
} from '../history'
import { SwarmProvider } from '../provider'
import { SwarmReader } from '../reader'
import { getSwarmStatus, setSwarmStatus } from '../status'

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

describe('getNewestExecutionLogs', () => {
  // An execution in every `every`th block
  const getLogs = (every: number) =>
    jest.fn(async ({ fromBlock, toBlock }) =>
      Array.from({ length: toBlock - fromBlock + 1 }, (_, i) => ({
        blockNumber: fromBlock + i,
        topics: [EXECUTION_SUCCESS],
      })).filter(({ blockNumber }) => blockNumber % every === 0),
    )

  it('stops before the first block once it has enough, and keeps the order', async () => {
    const provider = { getLogs: getLogs(2) } as unknown as Provider
    const { logs, fromBlock } = await getNewestExecutionLogs(provider, SAFE, 1, 10_000)

    expect(provider.getLogs).toHaveBeenCalledTimes(2)
    expect(logs).toHaveLength(50)
    expect(logs[0].blockNumber).toBe(fromBlock)
    expect(fromBlock).toBe(10_000 - 98)
    expect(logs[49].blockNumber).toBe(10_000)
  })

  it('keeps every execution of the oldest block it keeps', async () => {
    const provider = {
      getLogs: async () =>
        Array.from({ length: 60 }, (_, i) => ({
          blockNumber: 9_990 + Math.floor(i / 20),
          topics: [EXECUTION_SUCCESS],
        })),
    } as unknown as Provider
    const { logs, fromBlock } = await getNewestExecutionLogs(provider, SAFE, 1, 10_000)

    expect(fromBlock).toBe(9_990)
    expect(logs).toHaveLength(60)
  })

  it('takes smaller windows over the limit, and does not read all of a busy time', async () => {
    // Nothing in the newest 3,000 blocks, and one execution in each block before
    const all = getLogs(1)
    const provider = {
      getLogs: jest.fn(async (filter) => {
        const logs = (await all(filter)).filter(({ blockNumber }) => blockNumber <= 7_000)
        if (logs.length > 128) throw Object.assign(new Error('too many'), { code: -32005 })
        return logs
      }),
    }
    const { logs, fromBlock } = await getNewestExecutionLogs(provider as unknown as Provider, SAFE, 1, 10_000)

    expect(logs.map((log) => log.blockNumber)).toEqual(Array.from({ length: 50 }, (_, i) => 6_951 + i))
    expect(fromBlock).toBe(6_951)
    expect(provider.getLogs.mock.calls.length).toBeLessThan(25)
  })

  it('keeps received ETH apart, so that it does not count as an execution', async () => {
    const provider = {
      getLogs: async ({ fromBlock, toBlock }: { fromBlock: number; toBlock: number }) =>
        [
          { blockNumber: 4_000, topics: [EXECUTION_FAILURE] },
          { blockNumber: 4_500, topics: [SAFE_RECEIVED] },
        ].filter(({ blockNumber }) => blockNumber >= fromBlock && blockNumber <= toBlock),
    } as unknown as Provider
    const { logs, received, fromBlock } = await getNewestExecutionLogs(provider, SAFE, 1, 5_000)

    expect(fromBlock).toBe(1)
    expect(logs.map((log) => log.blockNumber)).toEqual([4_000])
    expect(received.map((log) => log.blockNumber)).toEqual([4_500])
  })

  it('passes other errors on', async () => {
    const provider = { getLogs: jest.fn().mockRejectedValue(new Error('gone')) }
    await expect(getNewestExecutionLogs(provider as unknown as Provider, SAFE, 1, 9)).rejects.toThrow('gone')
    expect(provider.getLogs).toHaveBeenCalledTimes(1)
  })

  it('reads every block once when there are few', async () => {
    const provider = { getLogs: getLogs(1000) } as unknown as Provider
    const { logs, fromBlock } = await getNewestExecutionLogs(provider, SAFE, 1, 5_000)

    expect(fromBlock).toBe(1)
    expect(logs.map((log) => log.blockNumber)).toEqual([1000, 2000, 3000, 4000, 5000])
  })
})

describe('getSwarmTxHistory', () => {
  const iface = Safe__factory.createInterface()
  let nonce = 12
  const word = (value: number) => hexZeroPad(`0x${value.toString(16)}`, 32)

  // The Safe's nonce is 12 at the state block; its last three executions are in the history, and the second one failed
  const executions = [
    { block: 110, nonce: 9, topic: EXECUTION_SUCCESS },
    { block: 120, nonce: 10, topic: EXECUTION_FAILURE },
    { block: 130, nonce: 11, topic: EXECUTION_SUCCESS },
  ].map((item, i) => ({ ...item, data: safeTx(i), txHash: word(i + 1) }))

  const rpc = jest.fn(async (method: string, params: any[]) => {
    switch (method) {
      case 'eth_chainId':
        return { result: '0x1' }
      case 'eth_blockNumber':
        return { result: '0xc8' }
      case 'eth_call':
        return { result: word(nonce) }
      case 'eth_getLogs':
        return {
          result: executions
            .filter((e) => e.block >= params[0].fromBlock && e.block <= params[0].toBlock)
            .map((e, i) => ({
              address: SAFE,
              topics: [e.topic, hashSafeTx(safe, { ...e.data, nonce: e.nonce })],
              data: word(0),
              blockNumber: `0x${e.block.toString(16)}`,
              blockHash: word(e.block),
              transactionHash: e.txHash,
              transactionIndex: '0x0',
              logIndex: `0x${i}`,
              removed: false,
            })),
        }
      case 'eth_getBlockByNumber':
        return {
          result: {
            number: params[0],
            hash: word(1),
            parentHash: word(1),
            timestamp: params[0],
            difficulty: '0x0',
            gasLimit: '0x1',
            gasUsed: '0x1',
            miner: constants.AddressZero,
            extraData: '0x',
            transactions: [],
          },
        }
      case 'eth_getTransactionByHash': {
        const e = executions.find((item) => item.txHash === params[0])!
        const { to, value, data, operation, safeTxGas, baseGas, gasPrice, gasToken, refundReceiver } = e.data
        return {
          result: {
            hash: e.txHash,
            blockHash: word(e.block),
            blockNumber: `0x${e.block.toString(16)}`,
            transactionIndex: '0x0',
            from: hexZeroPad('0x77', 20),
            to: SAFE,
            nonce: '0x1',
            gas: '0x1',
            gasPrice: '0x1',
            value: '0x0',
            chainId: '0x1',
            input: iface.encodeFunctionData('execTransaction', [
              ...([to, value, data, operation, safeTxGas, baseGas, gasPrice, gasToken, refundReceiver] as const),
              '0x',
            ]),
          },
        }
      }
      default:
        return { error: { code: -32601, message: method } }
    }
  })

  const load = async (base: { block: number; firstBlock: number }) => {
    const all = { blockHash: '0x', timestamp: 1, lastBlock: 200, lastTimestamp: 1, ...base }
    setSwarmStatus({ state: 'ready', base: all, node: 'http://node', failures: {} })
    const provider = new SwarmProvider(new SwarmReader({ rpc, newestAccount: jest.fn(), ens: jest.fn(), base: all }))
    const history = Object.values((await getSwarmTxHistory(provider, SAFE, '1.4.1'))!)
    const status = getSwarmStatus()
    return { history, range: status?.state === 'ready' ? status.history : undefined }
  }

  it('counts nonces back from the state block, over the failed execution, which is not listed', async () => {
    nonce = 12
    const { history, range } = await load({ block: 200, firstBlock: 100 })

    expect(history.map((item) => item.decodedTxData?.nonce)).toEqual([9, 11])
    expect(history.map((item) => item.timestamp)).toEqual([110_000, 130_000])
    expect(rpc).toHaveBeenCalledWith('eth_getLogs', [expect.objectContaining({ fromBlock: '0x64' })])
    expect(range).toMatchObject({ olderCount: 9, newerCount: 0 })
  })

  it('goes on after the state block, and counts what was executed since', async () => {
    nonce = 10
    const { history, range } = await load({ block: 115, firstBlock: 100 })

    expect(history.map((item) => item.decodedTxData?.nonce)).toEqual([9, 11])
    expect(range).toMatchObject({ olderCount: 9, newerCount: 2 })
  })

  it('finds the first nonce by its hash when the listed executions start after the state block', async () => {
    nonce = 4
    const { history, range } = await load({ block: 90, firstBlock: 100 })

    expect(history.map((item) => item.decodedTxData?.nonce)).toEqual([9, 11])
    expect(range).toMatchObject({ olderCount: 9, newerCount: 8 })
  })
})
