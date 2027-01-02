import { act, fireEvent, render, screen } from '@/tests/test-utils'
import * as debugLog from '@/services/ethswarm/debugLog'
import DebugLog from '.'

describe('DebugLog', () => {
  afterEach(() => jest.restoreAllMocks())

  it('is not there when the debug log is off', () => {
    render(<DebugLog />)
    expect(screen.queryByText('Debug log')).toBeNull()
  })

  it('copies the lines, and says so where that is not possible', async () => {
    jest.spyOn(debugLog, 'isDebug').mockReturnValue(true)
    jest.spyOn(debugLog, 'getDebugLog').mockReturnValue('lines')
    const writeText = jest.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'))
    Object.assign(navigator, { clipboard: { writeText } })
    render(<DebugLog />)
    const button = screen.getByRole('button', { name: 'Copy debug log' })
    await act(async () => void fireEvent.click(button))
    expect(writeText).toHaveBeenCalledWith('lines')
    expect(screen.getByRole('status').textContent).toBe('Copied.')
    await act(async () => void fireEvent.click(button))
    expect(screen.getByRole('status').textContent).toContain('did not let the app copy')
  })
})
