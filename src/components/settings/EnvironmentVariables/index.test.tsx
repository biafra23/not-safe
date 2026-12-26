import { act, fireEvent, render, waitFor } from '@/tests/test-utils'
import * as useChainId from '@/hooks/useChainId'
import * as client from '@/services/ethswarm/client'
import * as status from '@/services/ethswarm/status'
import { useAppSelector } from '@/store'
import { selectSwarmNode } from '@/store/settingsSlice'
import EnvironmentVariables from '.'

const Node = () => <output>{useAppSelector(selectSwarmNode)}</output>

describe('EnvironmentVariables', () => {
  const setFreedomOnly = jest.spyOn(status, 'setFreedomOnly')

  beforeEach(() => {
    setFreedomOnly.mockClear()
    // It loads the reader, which is not part of the tests
    jest.spyOn(client, 'checkNodeUrl').mockResolvedValue('')
    jest.spyOn(useChainId, 'default').mockReturnValue('1')
    // Where nothing is stored the page is not loaded again, which would reset the choice of Freedom Browser's node
    window.history.pushState({}, '', `/bzz/${'a'.repeat(64)}/settings/environment-variables/`)
  })

  afterEach(() => window.history.pushState({}, '', '/'))

  it('reads from a node saved here instead of the one of Freedom Browser', async () => {
    const { getByLabelText, getByRole } = render(
      <>
        <EnvironmentVariables />
        <Node />
      </>,
    )

    // Another setting says nothing of the node
    await act(async () => {
      fireEvent.click(getByRole('button', { name: 'Save' }))
    })
    expect(setFreedomOnly).not.toHaveBeenCalled()

    fireEvent.change(getByLabelText('Swarm node'), { target: { value: 'http://localhost:1633' } })
    fireEvent.click(getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(getByRole('status')).toHaveTextContent('http://localhost:1633'))
    expect(setFreedomOnly).toHaveBeenCalledWith(false)
  })
})
