import { act, render } from '@/tests/test-utils'
import { setFreedomSource, setFreedomUsage } from '@/services/ethswarm/status'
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
    const { container } = render(<FreedomLimit />)
    expect(container).toHaveTextContent('412 of 600 reads and 3.1 of 5 MB used this minute')
    expect(container).not.toHaveTextContent('Waiting')

    wait(4)
    act(() => setFreedomUsage({ ...usage, reads: 413, at: Date.now() }))
    wait(4)
    expect(container).toHaveTextContent('413 of 600')
    wait(2)
    expect(container).toBeEmptyDOMElement()
  })

  it('counts down while reads wait, and is not read out', () => {
    setFreedomSource({ connected: true, connect, waitUntil: Date.now() + 23_000 })
    const { container, getByTestId, queryByRole } = render(<FreedomLimit />)
    expect(container).toHaveTextContent('goes on in 23 s')
    wait(10)
    expect(container).toHaveTextContent('goes on in 13 s')
    expect(getByTestId('freedom-limit')).toHaveAttribute('aria-live', 'off')
    expect(queryByRole('alert')).toBeNull()

    // Until the next reads tell of themselves
    wait(14)
    expect(container).not.toHaveTextContent('Waiting')
    expect(container).toHaveTextContent('Reading through')
    wait(5)
    expect(container).toBeEmptyDOMElement()
  })

  it('does not show the use of a minute that is over', () => {
    setFreedomUsage({ ...usage, at: Date.now(), until: Date.now() + 1_500 })
    const { container } = render(<FreedomLimit />)
    expect(container).toHaveTextContent('412')
    wait(2)
    expect(container).toHaveTextContent(/^Reading through Freedom’s Swarm node$/)
  })

  it('is not there with another node', () => {
    setFreedomSource(undefined)
    expect(render(<FreedomLimit />).container).toBeEmptyDOMElement()
  })
})
