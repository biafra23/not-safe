import { act, render } from '@/tests/test-utils'
import { setFreedomSource, setFreedomUsage } from '@/services/ethswarm/status'
import { TxModalContext } from '@/components/tx-flow'
import FreedomLimit from '.'

const connect = jest.fn()
const usage = { reads: 412, maxReads: 600, bytes: 3.14 * 1024 ** 2, maxBytes: 5 * 1024 ** 2, until: Infinity }

const wait = (seconds: number) => {
  for (let i = 0; i < seconds; i++) act(() => void jest.advanceTimersByTime(1_000))
}

describe('FreedomLimit', () => {
  beforeEach(() => {
    jest.useFakeTimers()
    setFreedomSource({ connected: true, connect })
    setFreedomUsage({ ...usage, at: Date.now() })
  })

  afterEach(() => {
    act(() => {
      setFreedomSource(undefined)
      setFreedomUsage(undefined)
    })
    jest.useRealTimers()
  })

  it('says what is used of the limit while something is read, and then goes', () => {
    const { container, getByText } = render(<FreedomLimit />)
    expect(container).toHaveTextContent('412 of 600 reads and 3.1 of 5 MB used by this page this minute')
    expect(container).not.toHaveTextContent('Waiting')

    wait(4)
    act(() => setFreedomUsage({ ...usage, reads: 413, at: Date.now() }))
    wait(4)
    expect(container).toHaveTextContent('413 of 600')
    wait(2)
    expect(getByText(/Reading/)).not.toBeVisible()
  })

  it('counts down while reads wait, which is read out once', () => {
    setFreedomSource({ connected: true, connect, waitUntil: Date.now() + 23_000 })
    const { container, getByRole, getByText } = render(<FreedomLimit />)
    expect(container).toHaveTextContent('goes on in 23 s')
    wait(10)
    expect(container).toHaveTextContent('goes on in 13 s')
    expect(getByRole('status')).toHaveTextContent(/goes on within a minute$/)

    // Until the next reads tell of themselves
    wait(14)
    expect(container).not.toHaveTextContent('Waiting')
    expect(container).toHaveTextContent('Reading through')
    wait(5)
    expect(getByText(/Reading/)).not.toBeVisible()
  })

  it('does not show the use of a minute that is over', () => {
    setFreedomUsage({ ...usage, at: Date.now(), until: Date.now() + 1_500 })
    const { container } = render(<FreedomLimit />)
    expect(container).toHaveTextContent('412')
    wait(2)
    expect(container).toHaveTextContent(/^Reading through Freedom’s Swarm node$/)
  })

  it('is above the dialog of a transaction, and only of that', () => {
    const { getByTestId, rerender } = render(<FreedomLimit />)
    expect(getByTestId('freedom-limit')).not.toHaveClass('aboveDialog')
    const context = { txFlow: <div />, setTxFlow: jest.fn(), setFullWidth: jest.fn() }
    rerender(
      <TxModalContext.Provider value={context}>
        <FreedomLimit />
      </TxModalContext.Provider>,
    )
    expect(getByTestId('freedom-limit')).toHaveClass('aboveDialog')
  })

  it('is above the page for transactions of WalletConnect, which is a dialog too', () => {
    const { getByTestId } = render(<FreedomLimit />, { routerProps: { pathname: '/wallet-connect/transaction' } })
    expect(getByTestId('freedom-limit')).toHaveClass('aboveDialog')
  })

  it('is not there with another node', () => {
    setFreedomSource(undefined)
    expect(render(<FreedomLimit />).container).toBeEmptyDOMElement()
  })
})
