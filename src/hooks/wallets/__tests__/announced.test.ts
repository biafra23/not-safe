import type { WalletHelpers, WalletModule } from '@web3-onboard/common'
import {
  _forgetAnnouncedWallets,
  announcedWalletModule,
  findAnnouncedWallets,
  findRememberedWallet,
  getAnnouncedWallets,
  getWalletIconUrl,
  isWalletConnectedBefore,
  toRememberedWallet,
} from '../announced'

// The setup of the tests has a stand-in for it
const { default: injectedWalletModule } = jest.requireActual('@web3-onboard/injected-wallets')

const ICON = 'data:image/png;base64,iVBORw0KGgo='

const createProvider = (fields = {}) => ({ request: jest.fn(), on: jest.fn(), removeListener: jest.fn(), ...fields })

const announce = (info: object, provider: unknown = createProvider()) => {
  const detail = {
    info: { uuid: Math.random().toString(), name: 'Some', rdns: 'com.some', icon: ICON, ...info },
    provider,
  }
  window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail }))
  return provider
}

const metaMask = { name: 'MetaMask', rdns: 'io.metamask' }
const getLabels = () => getAnnouncedWallets().map(({ label }) => label)

const other = (label: string) =>
  ({ label, getIcon: async () => '', getInterface: jest.fn() } as unknown as WalletModule)
const getModules = (...others: string[]) =>
  [
    announcedWalletModule(() => others.map(other), { MetaMask: 'ethereum', Brave: 'ethereum', Phantom: 'phantom' })(
      {} as WalletHelpers,
    ) ?? [],
  ].flat() as WalletModule[]
const setWindowWallet = (provider: unknown) =>
  Object.defineProperty(window, 'ethereum', { value: provider, configurable: true, writable: true })

describe('announced wallets', () => {
  beforeEach(findAnnouncedWallets)

  afterEach(() => {
    _forgetAnnouncedWallets()
    setWindowWallet(undefined)
  })

  it('asks the wallets, and takes each once', () => {
    _forgetAnnouncedWallets()
    const provider = createProvider()
    const answer = () => announce({ ...metaMask, uuid: '1' }, provider)
    window.addEventListener('eip6963:requestProvider', answer)
    findAnnouncedWallets()
    window.removeEventListener('eip6963:requestProvider', answer)
    answer()
    announce({ ...metaMask, uuid: '2' }, provider)

    expect(getAnnouncedWallets()).toEqual([{ rdns: 'io.metamask', label: 'MetaMask', icon: ICON, provider }])
  })

  it('leaves out what is no wallet, and Coinbase, which has a module', () => {
    announce({}, {})
    announce({ name: 1 })
    announce({ rdns: undefined })
    announce({ name: 'Coinbase Wallet', rdns: 'com.coinbase.wallet' })
    window.dispatchEvent(new CustomEvent('eip6963:announceProvider'))
    expect(getLabels()).toEqual([])
  })

  it("calls Freedom Browser's wallet by its name, by its rdns or its flag", () => {
    announce({ name: 'Freedom', rdns: 'baby.freedom.browser' })
    expect(getLabels()).toEqual(['Freedom Browser'])

    _forgetAnnouncedWallets()
    findAnnouncedWallets()
    announce({ name: 'MetaMask', rdns: 'some.other' }, createProvider({ isMetaMask: true, isFreedomBrowser: true }))
    expect(getLabels()).toEqual(['Freedom Browser'])
  })

  it('takes the name as one short line of text', () => {
    announce({ name: ' A\u202eB\n\u200bC  D\u0000 ' })
    announce({ name: 'x'.repeat(100) })
    announce({ name: '\u200b\u3164' })
    announce({ name: 'MetaMask\u3164', rdns: 'com.other' })
    announce({ name: 'MetaMask', rdns: 'the official one' })
    expect(getLabels()).toEqual(['ABC D', 'x'.repeat(32), 'com.some', 'MetaMask (com.other)', 'MetaMask (browser)'])
  })

  it('tells wallets with the same name apart, and gives none the name of another one', () => {
    announce(metaMask)
    announce({ name: 'metamask', rdns: 'com.other' })
    announce({ name: 'MetaMask', rdns: 'io.metamaskwallet' })
    announce({ name: 'Ledger', rdns: 'com.other' })
    announce({ name: 'WalletConnect', rdns: '' })
    announce({ name: 'Some', rdns: 'com.a' })
    announce({ name: 'some', rdns: 'com.b' })
    announce({ name: 'Some', rdns: 'com.b' })
    expect(getLabels()).toEqual([
      'MetaMask',
      'metamask (com.other)',
      'MetaMask (io.metamaskwallet)',
      'Ledger (com.other)',
      'WalletConnect (browser)',
      'Some',
      'some (com.b)',
      'Some (3)',
    ])
  })

  it('takes only a picture as the icon, and never as a part of the page', () => {
    announce({ rdns: 'com.a', icon: 'https://example.com/a.png' })
    announce({ rdns: 'com.b', icon: '<svg onload="alert(1)"></svg>' })
    announce({ rdns: 'com.c', icon: 'data:text/html,<b>' })
    announce({ rdns: 'com.d', icon: ICON + 'A'.repeat(200_000) })
    announce({ rdns: 'com.e', icon: 'data:image/svg+xml;utf8,<svg></svg>' })
    const icons = getAnnouncedWallets().map(({ icon }) => icon)
    expect(new Set(icons.slice(0, 4)).size).toBe(1)
    expect(icons[0]).toMatch(/^<svg xmlns/)
    expect(icons[4]).toBe('data:image/svg+xml;utf8,%3Csvg>%3C/svg>')

    expect(getWalletIconUrl(ICON)).toBe(ICON)
    expect(getWalletIconUrl('<svg/>')).toBe('data:image/svg+xml;utf8,%3Csvg%2F%3E')
  })

  describe('module', () => {
    it('offers the announced wallets with their own provider', async () => {
      const provider = announce(metaMask)
      setWindowWallet(provider)
      const modules = getModules('MetaMask')
      expect(modules.map(({ label }) => label)).toEqual(['MetaMask'])
      expect(getModules('Brave', 'Phantom').map(({ label }) => label)).toEqual(['MetaMask', 'Phantom'])
      expect((await modules[0].getInterface({} as any)).provider).toBe(provider)
    })

    it('offers a wallet once that has its provider for Ethereum in another place', () => {
      const provider = announce({ name: 'New Phantom' })
      Object.assign(window, { phantom: { ethereum: provider } })
      expect(getModules('Phantom').map(({ label }) => label)).toEqual(['New Phantom'])
      Object.assign(window, { phantom: undefined })
    })

    it('offers what is at window.ethereum too if it was not announced, but not as MetaMask', async () => {
      // As Onboard itself finds it
      const getFound = () => {
        const device = { type: 'desktop', os: { name: 'Linux' }, browser: { name: 'Chrome' } }
        const find = announcedWalletModule(injectedWalletModule(), { MetaMask: 'ethereum' })
        return [find({ device } as WalletHelpers) ?? []].flat() as WalletModule[]
      }
      setWindowWallet(createProvider({ isMetaMask: true }))
      expect(getFound().map(({ label }) => label)).toEqual(['MetaMask'])

      announce({ name: 'Some' })
      expect(getFound().map(({ label }) => label)).toEqual(['Some', 'Detected Wallet'])
      expect(await getFound()[1].getIcon()).toMatch(/^<svg/)

      const metaMask = announce({ name: 'MetaMask', rdns: 'io.metamask' })
      expect(getFound().map(({ label }) => label)).toEqual(['Some', 'MetaMask', 'Detected Wallet'])
      setWindowWallet(createProvider({ isMetaMask: true, providers: [metaMask] }))
      expect(getFound().map(({ label }) => label)).toEqual(['Some', 'MetaMask'])
    })

    it('offers Freedom Browser under its name also if another one says it has it', () => {
      announce({ name: 'Freedom Browser', rdns: 'com.other' })
      announce({ name: 'Detected Wallet' })
      setWindowWallet(createProvider({ isMetaMask: true, isFreedomBrowser: true }))
      expect(getModules().map(({ label }) => label)).toEqual([
        'Freedom Browser (com.other)',
        'Detected Wallet (com.some)',
        'Freedom Browser',
      ])
    })

    it('offers only what is at window.ethereum where nothing was announced', () => {
      setWindowWallet(createProvider({ isMetaMask: true }))
      expect(getModules('MetaMask').map(({ label }) => label)).toEqual(['MetaMask'])
      setWindowWallet(createProvider({ isMetaMask: true, isFreedomBrowser: true }))
      expect(getModules('MetaMask').map(({ label }) => label)).toEqual(['Freedom Browser'])
    })
  })

  describe('remembered wallet', () => {
    it('is found by its rdns, not by its name', () => {
      announce({ name: 'Some', rdns: 'com.a' })
      expect(toRememberedWallet('Some')).toBe('eip6963:com.a')
      expect(toRememberedWallet('WalletConnect')).toBe('WalletConnect')

      _forgetAnnouncedWallets()
      findAnnouncedWallets()
      announce({ name: 'Some', rdns: 'com.b' })
      expect(findRememberedWallet('eip6963:com.a')).toBeUndefined()
      announce({ name: 'New name', rdns: 'com.a' })
      expect(findRememberedWallet('eip6963:com.a')).toMatchObject({ label: 'New name' })
      // Which one was it?
      announce({ name: 'New name', rdns: 'com.a' })
      expect(findRememberedWallet('eip6963:com.a')).toBeUndefined()
    })

    it('kept as "MetaMask" is MetaMask only', () => {
      expect(findRememberedWallet('MetaMask')).toBe('MetaMask')
      setWindowWallet(createProvider({ isMetaMask: true, isFreedomBrowser: true }))
      expect(findRememberedWallet('MetaMask')).toBeUndefined()
      announce({ name: 'Freedom', rdns: 'baby.freedom.browser' })
      expect(findRememberedWallet('MetaMask')).toBeUndefined()
      announce(metaMask)
      expect(findRememberedWallet('MetaMask')).toMatchObject({ rdns: 'io.metamask' })
      announce({ name: 'MetaMask Flask', rdns: 'io.metamask.flask' })
      expect(findRememberedWallet('MetaMask')).toMatchObject({ rdns: 'io.metamask' })
    })

    it('is a label where the wallet was not announced', () => {
      expect(findRememberedWallet('WalletConnect')).toBe('WalletConnect')
      announce({ name: 'Rabby' })
      expect(findRememberedWallet('Rabby')).toBeUndefined()
    })

    it('is connected again only if it gives its accounts without asking', async () => {
      const connected = (request: jest.Mock) => {
        announce({ rdns: 'com.a' }, createProvider({ request }))
        return isWalletConnectedBefore(getAnnouncedWallets().slice(-1)[0])
      }
      expect(await connected(jest.fn().mockResolvedValue(['0x1']))).toBe(true)
      expect(await connected(jest.fn().mockResolvedValue([]))).toBe(false)
      expect(await connected(jest.fn().mockRejectedValue(new Error('locked')))).toBe(false)
      const locked = { request: jest.fn().mockResolvedValue(['0x1']), _metamask: { isUnlocked: async () => false } }
      announce({ rdns: 'com.a' }, createProvider(locked))
      expect(await isWalletConnectedBefore(getAnnouncedWallets().slice(-1)[0])).toBe(false)
    })
  })
})
