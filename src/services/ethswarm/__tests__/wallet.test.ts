import { SwarmWalletProvider, switchToSwarmChain } from '../wallet'

const setup = (chainId = '0x1') => {
  const request = jest.fn(async ({ method }: { method: string }) => (method === 'eth_chainId' ? chainId : 'wallet'))
  const swarm = { send: jest.fn(async (method: string) => (method === 'eth_chainId' ? '0x1' : 'swarm')) }
  return { request, swarm, provider: new SwarmWalletProvider({ request } as any, swarm as any) }
}
const getMethods = ({ request }: ReturnType<typeof setup>) => request.mock.calls.map(([{ method }]) => method)

describe('SwarmWalletProvider', () => {
  it('reads nothing through the wallet', async () => {
    const all = setup()
    for (const method of ['eth_call', 'eth_getBalance', 'eth_getCode', 'eth_getTransactionReceipt', 'eth_anything']) {
      await expect(all.provider.send(method, [])).resolves.toBe('swarm')
    }
    expect(all.request).not.toHaveBeenCalled()
  })

  it('signs and sends through it', async () => {
    const all = setup()
    for (const method of ['eth_accounts', 'eth_signTypedData_v4', 'personal_sign', 'eth_estimateGas']) {
      await expect(all.provider.send(method, [])).resolves.toBe('wallet')
    }
    await expect(all.provider.send('eth_sendTransaction', [{}])).resolves.toBe('wallet')
    expect(all.swarm.send).not.toHaveBeenCalledWith('eth_sendTransaction', expect.anything())
  })

  it('sends nothing while the wallet is on another network', async () => {
    const all = setup('0x64')
    await expect(all.provider.send('eth_sendTransaction', [{}])).rejects.toThrow('wrong chain')
    expect(getMethods(all)).toEqual(['eth_chainId'])
  })

  it('asks the wallet itself to switch', async () => {
    const { request } = setup()
    await switchToSwarmChain({ request } as any, '1')
    expect(request).toHaveBeenCalledWith({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x1' }] })
  })
})
