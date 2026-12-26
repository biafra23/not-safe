import { act, fireEvent, render, waitFor } from '@/tests/test-utils'
import LoadSwarmNode from '@/components/welcome/WelcomeLogin/LoadSwarmNode'
import * as useChainId from '@/hooks/useChainId'
import * as client from '@/services/ethswarm/client'
import * as status from '@/services/ethswarm/status'
import { useAppSelector } from '@/store'
import { selectSwarmNode } from '@/store/settingsSlice'
import EnvironmentVariables from '.'

const Node = () => <output>{useAppSelector(selectSwarmNode)}</output>

describe('Saving a Swarm node', () => {
  beforeEach(() => {
    // It loads the reader, which is not part of the tests
    jest.spyOn(client, 'checkNodeUrl').mockResolvedValue('')
    jest.spyOn(useChainId, 'default').mockReturnValue('1')
    // Where nothing is stored the settings do not load the page again, which would reset the choice
    window.history.pushState({}, '', `/bzz/${'a'.repeat(64)}/`)
  })

  afterEach(() => window.history.pushState({}, '', '/'))

  it.each([
    ['settings', <EnvironmentVariables key="" />],
    ['welcome page', <LoadSwarmNode key="" onSave={() => {}} />],
  ])('ends the choice of Freedom Browser’s own node: %s', async (_, form) => {
    const setFreedomOnly = jest.spyOn(status, 'setFreedomOnly')
    const { getByLabelText, getByRole } = render(
      <>
        {form}
        <Node />
      </>,
    )

    // Also an empty field, which means to choose automatically
    for (const node of ['http://localhost:1633', '']) {
      setFreedomOnly.mockClear()
      fireEvent.change(getByLabelText('Swarm node'), { target: { value: node } })
      await waitFor(() => expect(getByRole('button', { name: 'Save' })).toBeEnabled())
      // The form takes over what was saved only after the click
      await act(async () => {
        fireEvent.click(getByRole('button', { name: 'Save' }))
      })
      await waitFor(() => expect(setFreedomOnly).toHaveBeenCalledWith(false))
      await waitFor(() => expect(getByRole('status').textContent).toBe(node))
    }
  })
})
