import { fireEvent, render, screen } from '@/tests/test-utils'
import * as useChainId from '@/hooks/useChainId'
import * as useWallet from '@/hooks/wallets/useWallet'
import { setSwarmStatus, type SwarmStatus } from '@/services/ethswarm/status'
import ErrorMessage from '@/components/tx/ErrorMessage'
import FeedbackLink from '.'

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
    render(<FeedbackLink error={`Safe ${SAFE} was not found at https://secret.example`}>Report</FeedbackLink>, {
      routerProps,
    })
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByText('Report'))

    const link = screen.getByText('Open the form')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')

    const url = new URL(link.getAttribute('href') ?? '')
    const dialog = screen.getByRole('dialog')
    for (const [id, value] of url.searchParams) {
      if (id !== 'template') expect(dialog).toHaveTextContent(value.replace(/\s+/g, ' '))
    }
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      component: 'app',
      page: 'transactions/queue',
      wallet: 'MetaMask',
      source: 'own Swarm node',
      block: expect.stringMatching(/^24,000,000 \(Dec \d+, 2026/),
      error: 'Safe […] was not found at […]',
    })
    for (const secret of [SAFE, OWNER, 'secret', 'eyJ', 'localhost']) {
      expect(decodeURIComponent(url.search)).not.toContain(secret)
      expect(dialog).not.toHaveTextContent(secret)
    }

    fireEvent.click(screen.getByText('Cancel'))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('takes the error of Swarm where there is no other', () => {
    setSwarmStatus({ state: 'error', message: `Reading ${SAFE} failed` })
    render(<FeedbackLink>Report</FeedbackLink>, { routerProps })
    fireEvent.click(screen.getByText('Report'))
    expect(screen.getByRole('dialog')).toHaveTextContent('Reading […] failed')
    expect(screen.getByRole('dialog')).toHaveTextContent('not connected to Swarm')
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
