import { fireEvent, render, waitFor } from '@/tests/test-utils'
import * as status from '@/services/ethswarm/status'
import LoadSwarmNode from '../LoadSwarmNode'

// It is a module of the Swarm reader, which only a browser loads
jest.mock('@/services/ethswarm/client', () => ({ checkNodeUrl: async (url: string) => url }))

describe('LoadSwarmNode', () => {
  it("ends the choice of Freedom Browser's own node, also where the node stays the same", async () => {
    const setFreedomOnly = jest.spyOn(status, 'setFreedomOnly')
    const onSave = jest.fn()
    const { findByRole } = render(<LoadSwarmNode onSave={onSave} />, {
      initialReduxState: { settings: { env: { rpc: {}, swarmNode: 'http://localhost:1633' } } } as any,
    })

    const button = await findByRole('button', { name: 'Save' })
    await waitFor(() => expect(button).toBeEnabled())
    fireEvent.click(button)
    await waitFor(() => expect(onSave).toHaveBeenCalled())
    expect(setFreedomOnly).toHaveBeenCalledWith(false)
  })
})
