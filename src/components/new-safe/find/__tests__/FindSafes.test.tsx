import { act, cleanup, fireEvent, render, screen, waitFor } from '@/tests/test-utils'
import FindSafes from '..'
import { _sortSafes } from '../useOwnedSafes'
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
    connect()
    jest.spyOn(useChains, 'useCurrentChain').mockReturnValue(chain as any)
    check.mockResolvedValue(owner)
  })

  const claim = (safes: string[], next: number | null = null) => ({ block: 800, timestamp: 1_700_000_000, safes, next })

  const connect = () => {
    const provider = Object.assign(Object.create(SwarmProvider.prototype), { blockTime: async () => 1_800_000_000 })
    const owners = { find, check }
    Object.defineProperty(provider, 'owners', { get: () => owners })
    jest.spyOn(web3, 'useMultiWeb3ReadOnly').mockReturnValue(provider)
  }

  const search = async (added: string[] = [], addedOwner = OWNER) => {
    const addedSafes = {
      1: Object.fromEntries(added.map((safe) => [safe, { owners: [{ value: addedOwner }], threshold: 1 }])),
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
    expect(_sortSafes([a, b, a, c], [c.toLowerCase()])).toEqual([c, a, b])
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
    await screen.findByText(/from before the end of the index.*may be one since/)
    expect(screen.queryByText(/newest blocks are not final/)).not.toBeInTheDocument()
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

  it('checks added Safes also without an index', async () => {
    find.mockRejectedValue(new Error('timeout'))
    const { container } = await search([toAddress(3)])
    await waitFor(() => expect(getLinks(container)).toHaveLength(1))
    expect(screen.getByText(/The index of owners could not be read.*timeout/)).toBeInTheDocument()
    expect(screen.getByText(/Only Safes that you have added are checked/)).toBeInTheDocument()
  })

  it('checks added Safes that had other owners, and says where none is of this one', async () => {
    find.mockResolvedValueOnce(claim([]))
    const { container } = await search([toAddress(3)], toAddress(9))
    await waitFor(() => expect(getLinks(container)).toHaveLength(1))

    find.mockRejectedValue(new Error('timeout'))
    check.mockResolvedValue({ ...at, result: 'notOwner' })
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Find' })))
    expect(await screen.findByText(/None of the Safes that you have added/)).toBeInTheDocument()
  })

  it('goes on saying that there was no index, and takes nothing from a state before its end', async () => {
    find.mockRejectedValue(new Error('timeout'))
    check.mockRejectedValueOnce(new Error('lost'))
    await search([toAddress(3)])
    await act(async () => void fireEvent.click(await screen.findByRole('button', { name: 'Try again' })))
    expect(screen.getByText(/The index of owners could not be read.*timeout/)).toBeInTheDocument()
    cleanup()

    find.mockReset().mockResolvedValue(claim([toAddress(4)]))
    check.mockReset().mockResolvedValue({ ...at, block: 700, result: 'notKnown' })
    await search()
    expect(await screen.findByText(/may be one since/)).toHaveTextContent(toAddress(4))
    expect(screen.queryByText(/No Safe was found/)).not.toBeInTheDocument()

    check.mockResolvedValue({ ...at, result: 'otherCode' })
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Check again' })))
    expect(await screen.findByText(/not the code of a Safe that this app knows/)).toHaveTextContent(toAddress(4))
    expect(screen.queryByText(/may be one since/)).not.toBeInTheDocument()
    expect(screen.queryByText(/No Safe was found/)).not.toBeInTheDocument()
  })

  it('goes on to the next page while there is nothing new, and keeps what it read where the one after it fails', async () => {
    find.mockResolvedValueOnce(claim([toAddress(1)], 1000))
    const { container } = await search()
    const more = () => act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Look for more' })))
    find.mockResolvedValueOnce(claim([toAddress(1)], 2000)).mockRejectedValueOnce(new Error('timeout'))
    await more()
    await screen.findByText(/The rest of the index could not be read/)

    find.mockClear().mockResolvedValueOnce(claim([toAddress(2)], 3000))
    await more()
    await waitFor(() => expect(getLinks(container)).toHaveLength(2))
    expect(find.mock.calls).toEqual([[OWNER, 2000]])
  })

  it('reads an index that changed between two pages from its start', async () => {
    find.mockResolvedValueOnce(claim([toAddress(1)], 1000))
    const { container } = await search()
    await waitFor(() => expect(getLinks(container)).toHaveLength(1))
    expect(screen.getByText(toAddress(1), { exact: false })).toBeInTheDocument()

    const newer = { ...claim([toAddress(1), toAddress(2)]), block: 850 }
    find.mockResolvedValueOnce({ ...newer, safes: [] }).mockResolvedValueOnce(newer)
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Look for more' })))
    await waitFor(() => expect(getLinks(container)).toHaveLength(2))
    expect(find).toHaveBeenLastCalledWith(OWNER)
  })

  it('says what it could not judge, once, and where the state is older than the index', async () => {
    const [mine, other] = [toAddress(3), toAddress(4)]
    find.mockResolvedValue(claim([mine, other]))
    check.mockImplementation(async (_, safe) =>
      safe === other ? { ...at, block: 900, result: 'notKnown' } : { ...owner, block: 700 },
    )
    await search()
    expect(await screen.findByText(/of a version that this app does not know/)).toHaveTextContent(other)
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
    expect(screen.getByText(/before the end of the index, so they may have changed since/)).toBeInTheDocument()
    expect(screen.getByText(/newest blocks are not final/)).toBeInTheDocument()
  })

  it('says so where the connection is replaced', async () => {
    find.mockResolvedValue(claim([toAddress(1)]))
    const { container, rerender } = await search()
    await waitFor(() => expect(getLinks(container)).toHaveLength(1))
    jest.spyOn(web3, 'useMultiWeb3ReadOnly').mockReturnValue(undefined)
    rerender(<FindSafes />)
    expect(screen.getByText(/You can search again once it is back/)).toBeInTheDocument()
    connect()
    rerender(<FindSafes />)
    expect(getLinks(container)).toHaveLength(0)
    expect(screen.getByText(/Please search again/)).toBeInTheDocument()

    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Find' })))
    await waitFor(() => expect(getLinks(container)).toHaveLength(1))
    expect(screen.queryByText(/Please search again/)).not.toBeInTheDocument()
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
    find.mockResolvedValueOnce(claim(safes, 1000))
    const { container } = await search()
    await waitFor(() => expect(getLinks(container)).toHaveLength(10))
    expect(check).toHaveBeenCalledTimes(10)

    await act(async () => void fireEvent.click(screen.getByRole('button', { name: /Check 2 more/ })))
    await waitFor(() => expect(getLinks(container)).toHaveLength(12))
    expect(find).toHaveBeenCalledTimes(1)

    find.mockReset().mockRejectedValueOnce(new Error('timeout'))
    find.mockResolvedValueOnce(claim([safes[0], toAddress(99)]))
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Look for more' })))
    await screen.findByText(/The rest of the index could not be read.*timeout/)

    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Look for more' })))
    await waitFor(() => expect(getLinks(container)).toHaveLength(13))
    expect(find).toHaveBeenLastCalledWith(OWNER, 1000)
    expect(screen.queryByRole('button', { name: /more/ })).not.toBeInTheDocument()
  })
})
