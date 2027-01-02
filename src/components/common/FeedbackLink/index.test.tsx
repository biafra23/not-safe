import { fireEvent, render, screen } from '@/tests/test-utils'
import * as useChainId from '@/hooks/useChainId'
import * as useWallet from '@/hooks/wallets/useWallet'
import { setSwarmStatus, type SwarmStatus } from '@/services/ethswarm/status'
import ErrorBoundary from '@/components/common/ErrorBoundary'
import ErrorMessage from '@/components/tx/ErrorMessage'
import FeedbackLink, { FeedbackDialog } from '.'
import { setLastError } from '@/services/feedback/lastError'

const SAFE = '0x1111111111111111111111111111111111111111'
const OWNER = '0x2222222222222222222222222222222222222222'
const ready = {
  state: 'ready',
  base: { block: 24000000, timestamp: 1798000000 },
  node: 'https://secret.example:1633',
  failures: {},
} as unknown as SwarmStatus

describe('FeedbackLink', () => {
  beforeEach(() => {
    jest.spyOn(useChainId, 'default').mockReturnValue('1')
    jest.spyOn(useWallet, 'default').mockReturnValue({ label: 'MetaMask', address: OWNER } as any)
    setSwarmStatus(ready)
  })
  afterEach(() => setSwarmStatus(undefined))

  const routerProps = {
    pathname: '/transactions/queue',
    asPath: `/transactions/queue?safe=eth:${SAFE}&tx=eyJ`,
    query: { safe: SAFE },
  }

  it('shows what is filled in before GitHub opens, and nothing private is in it', () => {
    const link = <FeedbackLink error={`Safe ${SAFE} was not found at https://secret.example`}>Report</FeedbackLink>
    const { rerender } = render(
      <>
        {link}
        <FeedbackDialog />
      </>,
      { routerProps },
    )
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByText('Report'))

    // The error that has the link can go away meanwhile
    rerender(
      <>
        {null}
        <FeedbackDialog />
      </>,
    )
    const button = screen.getByText('Open the form')
    expect(button).toHaveAttribute('target', '_blank')
    expect(button).toHaveAttribute('rel', 'noopener noreferrer')

    const url = new URL(button.getAttribute('href') ?? '')
    const dialog = screen.getByRole('dialog')
    for (const [id, value] of url.searchParams) {
      if (id !== 'template') expect(dialog).toHaveTextContent(value.replace(/\s+/g, ' '))
    }
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      component: 'app',
      page: 'transactions/queue',
      wallet: 'MetaMask',
      source: 'another Swarm node',
      block: '24,000,000 (2026-12-23 04:26 UTC)',
      error: 'Safe […] was not found at […]',
    })
    for (const secret of [SAFE, OWNER, 'secret', 'eyJ', 'localhost']) {
      expect(decodeURIComponent(url.search)).not.toContain(secret)
      expect(dialog).not.toHaveTextContent(secret)
    }

    fireEvent.change(screen.getByLabelText('Last error'), { target: { value: 'My own words' } })
    expect(screen.getByText('Open the form').getAttribute('href')).toContain('error=My+own+words')

    fireEvent.click(screen.getByText('Cancel'))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('asks the app for nothing after a crash', () => {
    // What crashed the app can be what these read
    jest.spyOn(useChainId, 'default').mockImplementation(() => {
      throw new Error('broken')
    })
    jest.spyOn(useWallet, 'default').mockImplementation(() => {
      throw new Error('broken')
    })
    const crash = { error: new Error(`Reading ${SAFE} failed`), componentStack: '', resetError: () => {} }
    render(<ErrorBoundary {...crash} eventId="" />, { routerProps })
    fireEvent.click(screen.getByText('Report this problem'))
    expect(screen.getByLabelText('Last error')).toHaveValue('Error: Reading […] failed')
    expect(screen.getByRole('dialog')).toHaveTextContent('Walletunknown')
    expect(screen.getByRole('dialog')).toHaveTextContent('Data sourceunknown')
    fireEvent.click(screen.getByText('Cancel'))
  })

  it('takes no other error where nothing is left of its own, and closes with the page', () => {
    setLastError('Another one')
    const { unmount } = render(
      <>
        <FeedbackLink error={SAFE}>Report</FeedbackLink>
        <FeedbackDialog />
      </>,
      { routerProps },
    )
    fireEvent.click(screen.getByText('Report'))
    expect(screen.getByLabelText('Last error')).toHaveValue('[…]')
    unmount()
    render(<FeedbackDialog />, { routerProps })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('is in messages of errors, not in those of warnings', () => {
    const { rerender } = render(<ErrorMessage error={new Error('x')}>Failed</ErrorMessage>, { routerProps })
    expect(screen.getByText('Report this problem')).toBeInTheDocument()
    rerender(
      <ErrorMessage error={new Error('x')} level="warning">
        Careful
      </ErrorMessage>,
    )
    expect(screen.queryByText('Report this problem')).toBeNull()
  })
})
