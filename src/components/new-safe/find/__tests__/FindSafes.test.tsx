import { act, fireEvent, render, screen, waitFor } from '@/tests/test-utils'
import FindSafes from '..'
import { sortSafes } from '../useOwnedSafes'
import * as useChains from '@/hooks/useChains'
import * as web3 from '@/hooks/wallets/web3'
import type { OwnerCheck } from '@/services/ethswarm/client'
import { SwarmProvider } from '@/services/ethswarm/provider'
import { getAddress } from 'ethers/lib/utils'

const toAddress = (n: number) => getAddress(`0x${n.toString(16).padStart(40, '0')}`)
const OWNER = toAddress(0xffff)
const at = { block: 900 }
const owner: OwnerCheck = { ...at, result: 'owner', threshold: 2, owners: 3, version: '1.4.1' }

describe('FindSafes', () => {
  const find = jest.fn()
  const check = jest.fn()
  const chain = { chainId: '1', shortName: 'eth', features: [] }

  beforeEach(() => {
    jest.resetAllMocks()
    // The store keeps the added Safes there
    localStorage.clear()
    const provider = Object.assign(Object.create(SwarmProvider.prototype), { blockTime: async () => 1_800_000_000 })
    const owners = { find, check }
    Object.defineProperty(provider, 'owners', { get: () => owners })
    jest.spyOn(web3, 'useMultiWeb3ReadOnly').mockReturnValue(provider)
    jest.spyOn(useChains, 'useCurrentChain').mockReturnValue(chain as any)
    check.mockResolvedValue(owner)
  })

  const claim = (safes: string[], next: number | null = null) => ({ block: 800, timestamp: 1_700_000_000, safes, next })

  const search = async (added: string[] = []) => {
    const addedSafes = {
      1: Object.fromEntries(added.map((safe) => [safe, { owners: [{ value: OWNER }], threshold: 1 }])),
    }
    const view = render(<FindSafes />, { initialReduxState: { addedSafes } as any })
    fireEvent.change(screen.getByLabelText(/Address of an owner/), { target: { value: OWNER } })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Find' })).toBeEnabled())
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Find' })))
    return view
  }
  const getLinks = (container: HTMLElement) =>
    [...container.querySelectorAll('a[href*="/balances"]')].map((a) => a.getAttribute('href'))

  it('puts known Safes first, once each', () => {
    const [a, b, c] = [1, 2, 3].map(toAddress)
    expect(sortSafes([a, b, a, c], [c.toLowerCase()])).toEqual([c, a, b])
  })

  it('shows only Safes that have the owner now, with a warning, and the added ones first', async () => {
    const [stranger, former, mine] = [0x1, 0x2, 0x3].map(toAddress)
    find.mockResolvedValue(claim([stranger, former, mine]))
    check.mockImplementation(async (_, safe) => (safe === former ? { ...at, result: 'notOwner' } : owner))
    const { container } = await search([mine])

    await screen.findByText('Safes that you have added')
    await screen.findByText(/One Safe is not shown/)
    expect(find).toHaveBeenCalledWith(OWNER)
    expect(getLinks(container).map((href) => decodeURIComponent(href!))).toEqual([
      expect.stringContaining(mine),
      expect.stringContaining(stranger),
    ])
    expect(screen.getByText(/Anyone can create a Safe that names any address/)).toBeInTheDocument()
    expect(screen.getByText(/The index goes up to block/)).toHaveTextContent('can still have this address as an owner')
  })

  it('does not say no where it does not know', async () => {
    const [safe] = [toAddress(1)]
    find.mockResolvedValue(claim([safe]))
    check.mockResolvedValueOnce({ ...at, result: 'unknown', reason: 'missing' })
    const { container } = await search()
    await screen.findByText(/The owners of one Safe could not be read/)
    expect(screen.queryByText(/No Safe was found/)).not.toBeInTheDocument()
    expect(getLinks(container)).toEqual([])

    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Try again' })))
    await waitFor(() => expect(getLinks(container)).toHaveLength(1))
    expect(screen.queryByText(/could not be read/)).not.toBeInTheDocument()
  })

  it('takes an older state than the index for no answer', async () => {
    find.mockResolvedValue(claim([toAddress(1)]))
    check.mockResolvedValue({ block: 700, result: 'notOwner' })
    await search()
    await screen.findByText(/not known: .*older than the index/)
    expect(screen.queryByText(/No Safe was found/)).not.toBeInTheDocument()
  })

  it('checks added Safes whether the index names them or not, and forgets them for another address', async () => {
    find.mockResolvedValue(claim([toAddress(1)], 1000))
    const mine = toAddress(3)
    const { container } = await search([mine])
    await waitFor(() => expect(getLinks(container)).toHaveLength(2))
    expect(check).toHaveBeenCalledWith(OWNER, mine)

    fireEvent.change(screen.getByLabelText(/Address of an owner/), { target: { value: toAddress(5) } })
    await waitFor(() => expect(getLinks(container)).toHaveLength(0))
  })

  it('does not search for what is not an address', async () => {
    render(<FindSafes />)
    const button = screen.getByRole('button', { name: 'Find' })
    expect(button).toBeDisabled()
    fireEvent.change(screen.getByLabelText(/Address of an owner/), { target: { value: '0x12' } })
    await act(async () => void fireEvent.click(button))
    await waitFor(() => expect(button).toBeDisabled())
    expect(find).not.toHaveBeenCalled()
  })

  it('says why it found nothing', async () => {
    find.mockResolvedValue(claim([]))
    await search()
    await screen.findByText('No Safe was found that has this address as an owner.')
    find.mockRejectedValue(Object.assign(new Error('not published'), { name: 'NoDataset' }))
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Find' })))
    await screen.findByText(/knows of no index of owners/)
    find.mockRejectedValue(new Error('timeout'))
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Find' })))
    await screen.findByText(/The search failed.*timeout/)
  })

  it('reads the owners of ten at a time, and then goes on in the index', async () => {
    const safes = Array.from({ length: 12 }, (_, i) => toAddress(i + 1))
    find.mockResolvedValueOnce(claim(safes, 1000)).mockResolvedValueOnce(claim([safes[0], toAddress(99)]))
    const { container } = await search()
    await waitFor(() => expect(getLinks(container)).toHaveLength(10))
    expect(check).toHaveBeenCalledTimes(10)

    await act(async () => void fireEvent.click(screen.getByRole('button', { name: /Check 2 more/ })))
    await waitFor(() => expect(getLinks(container)).toHaveLength(12))
    expect(find).toHaveBeenCalledTimes(1)

    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Look for more' })))
    await waitFor(() => expect(getLinks(container)).toHaveLength(13))
    expect(find).toHaveBeenLastCalledWith(OWNER, 1000)
    expect(screen.queryByRole('button', { name: /more/ })).not.toBeInTheDocument()
  })
})
