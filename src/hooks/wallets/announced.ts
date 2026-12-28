import type { EIP1193Provider, WalletInit } from '@web3-onboard/common'
import ExternalStore from '@/services/ExternalStore'

/**
 * Wallets in the browser say themselves who they are (EIP-6963). Onboard does not listen, and names what it finds at
 * `window.ethereum` by the flags there, which many wallets copy from MetaMask.
 */
export type AnnouncedWallet = {
  /** The wallet's own domain in reverse, such as io.metamask. Unlike the id and the name, it stays the same */
  rdns: string
  /** Unique among the wallets offered: Onboard knows a wallet by it */
  label: string
  icon: string
  provider: EIP1193Provider
}

type Announcement = { uuid: string; rdns: string; name: string; icon: string; provider: EIP1193Provider }

const FREEDOM = { rdns: 'baby.freedom.browser', label: 'Freedom Browser' }
const METAMASK = { rdns: 'io.metamask', label: 'MetaMask' }

/** Its own module finds the extension as well */
const COINBASE = 'com.coinbase.wallet'

const TAKEN = /^(ledger|trezor|keystone|coinbase wallet|walletconnect.*|freedom browser|detected wallet)$/i

const MAX_NAME = 32
const MAX_RDNS = 100
const RDNS = /^[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63}){1,5}$/
const MAX_ICON = 200_000

const DEFAULT_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#636669" stroke-width="2"><rect x="3" y="6" width="18" height="13" rx="2"/><path d="M15 12.5h3"/></svg>'

const { getStore, setStore, useStore } = new ExternalStore<AnnouncedWallet[]>([])

export const getAnnouncedWallets = (): AnnouncedWallet[] => getStore() ?? []
export const useAnnouncedWallets = (): AnnouncedWallet[] => useStore() ?? []

/** One line of text, without characters that are not seen or that turn the text around */
const cleanText = (text: string, max: number): string => {
  const line = text
    .replace(/[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
  return [...line].slice(0, max).join('')
}

/** Only a picture in the text itself: any other address would be asked for it. Onboard puts what has a "<svg" in the page */
const cleanIcon = (icon: unknown): string => {
  const isImage =
    typeof icon === 'string' && icon.length <= MAX_ICON && /^data:image\/(png|jpeg|gif|webp|svg\+xml)[;,]/i.test(icon)
  return isImage ? icon.replace(/^data:image/i, 'data:image').replace(/</g, '%3C') : DEFAULT_ICON
}

const isFreedom = (provider: unknown, rdns?: string): boolean =>
  rdns === FREEDOM.rdns || !!(provider as { isFreedomBrowser?: boolean } | undefined)?.isFreedomBrowser

const readAnnouncement = (detail: any): Announcement | undefined => {
  const { info, provider } = detail ?? {}
  if (typeof provider?.request !== 'function' || typeof provider.on !== 'function') return
  if ([info?.uuid, info?.rdns, info?.name].some((text) => typeof text !== 'string')) return
  return {
    uuid: info.uuid,
    rdns: cleanText(info.rdns, MAX_RDNS).toLowerCase(),
    name: cleanText(info.name, MAX_NAME),
    icon: cleanIcon(info.icon),
    provider,
  }
}

/** MetaMask itself, also on phones or as Flask */
const isMetaMask = (rdns: string): boolean => rdns === METAMASK.rdns || rdns.startsWith(`${METAMASK.rdns}.`)

/** The name of another wallet, or what the app takes for one of the other modules */
const isTaken = (name: string, rdns: string): boolean =>
  TAKEN.test(name) || (name.toLowerCase() === METAMASK.label.toLowerCase() && !isMetaMask(rdns))

const toWallets = (announcements: Announcement[]): AnnouncedWallet[] => {
  const labels = new Set<string>()
  return announcements.map(({ rdns, name, icon, provider }) => {
    // It is shown to tell wallets apart, so it must not be any text
    const domain = RDNS.test(rdns) ? rdns : ''
    const isOwn = isFreedom(provider, rdns)
    const ownName = isOwn ? FREEDOM.label : name || domain || 'Browser wallet'
    const base = !isOwn && isTaken(ownName, rdns) ? `${ownName} (${domain || 'browser'})` : ownName
    let label = base
    for (let i = 2; labels.has(label.toLowerCase()); i++) label = `${base} (${i === 2 && domain ? domain : i})`
    labels.add(label.toLowerCase())
    return { rdns, label, icon, provider }
  })
}

let stopListening: (() => void) | undefined

/** Asks the wallets for who they are. Those that are there answer at once, others may follow */
export const findAnnouncedWallets = () => {
  if (typeof window === 'undefined' || stopListening) return
  const announcements: Announcement[] = []

  const onAnnounce = (event: Event) => {
    const found = readAnnouncement((event as CustomEvent).detail)
    if (!found || found.rdns === COINBASE) return
    // A wallet answers each time that anyone asks
    if (announcements.some(({ uuid, provider }) => uuid === found.uuid || provider === found.provider)) return
    announcements.push(found)
    setStore(toWallets(announcements))
  }

  window.addEventListener('eip6963:announceProvider', onAnnounce)
  stopListening = () => window.removeEventListener('eip6963:announceProvider', onAnnounce)
  window.dispatchEvent(new Event('eip6963:requestProvider'))
}

/** For tests */
export const _forgetAnnouncedWallets = () => {
  stopListening?.()
  stopListening = undefined
  setStore([])
}

const toKey = ({ label }: { label: string }) => label.toLowerCase()

const toModule = ({ label, icon, provider }: Pick<AnnouncedWallet, 'label' | 'icon' | 'provider'>) => ({
  label,
  getIcon: async () => icon,
  getInterface: async () => ({ provider }),
})

/** What Onboard calls a wallet that it does not know */
const UNKNOWN = 'Detected Wallet'

/** The provider there, or those in it, as some wallets have one for each chain */
const getProvidersAt = (place: string | undefined): unknown[] => {
  const found = place ? (window as any)[place] : undefined
  if (!found) return []
  const all = Array.isArray(found.providers) ? found.providers : [found.providers?.ethereum]
  return [found, found.ethereum, found.provider, ...all]
}

/**
 * The announced wallets, and what `findOthers` finds that is none of them. A "MetaMask" that was not announced, while
 * others were, is another wallet with its flag, and gets a name that says nothing.
 * @param places where in `window` it finds the wallet with each label
 */
export const announcedWalletModule =
  (findOthers: WalletInit, places: Record<string, string>): WalletInit =>
  (helpers) => {
    if (typeof window === 'undefined') return null

    const atWindow = window.ethereum as EIP1193Provider | undefined
    const wallets: Parameters<typeof toModule>[0][] = [...getAnnouncedWallets()]
    if (atWindow && isFreedom(atWindow) && !wallets.some(({ label }) => label === FREEDOM.label)) {
      wallets.push({ label: FREEDOM.label, icon: DEFAULT_ICON, provider: atWindow })
    }

    const taken = new Set(wallets.map(toKey))
    const providers = new Set<unknown>(wallets.map(({ provider }) => provider))
    const others = [findOthers(helpers) ?? []]
      .flat()
      .filter((other) => !getProvidersAt(places[other.label]).some((provider) => providers.has(provider)))
      .map((other) =>
        wallets.length && other.label === METAMASK.label
          ? { ...other, label: UNKNOWN, getIcon: async () => DEFAULT_ICON }
          : other,
      )
      .filter((other) => !taken.has(toKey(other)))
    return [...wallets.map(toModule), ...others]
  }

const REMEMBERED = 'eip6963:'

/** What is kept to connect the same wallet again: its name could be that of another one the next time */
export const toRememberedWallet = (label: string): string => {
  const rdns = getAnnouncedWallets().find((wallet) => wallet.label === label)?.rdns
  return rdns ? REMEMBERED + rdns : label
}

/** The wallet that was remembered, if it is there and there is no doubt which one it is. A label where it was not announced */
export const findRememberedWallet = (remembered: string): AnnouncedWallet | string | undefined => {
  const announced = getAnnouncedWallets()
  const findOnly = (isIt: (rdns: string) => boolean) => {
    const found = announced.filter((wallet) => isIt(wallet.rdns))
    return found.length === 1 ? found[0] : undefined
  }

  if (remembered.startsWith(REMEMBERED)) return findOnly((rdns) => rdns === remembered.slice(REMEMBERED.length))
  // Kept before wallets were known by their rdns, when any wallet with MetaMask's flag had its name
  if (remembered === METAMASK.label) {
    if (announced.length) return findOnly((rdns) => rdns === METAMASK.rdns) ?? findOnly(isMetaMask)
    return typeof window !== 'undefined' && isFreedom(window.ethereum) ? undefined : remembered
  }
  return announced.some(({ label }) => label === remembered) ? undefined : remembered
}

/** Whether it gives its accounts without asking the user */
export const isWalletConnectedBefore = async ({ provider }: AnnouncedWallet): Promise<boolean> => {
  try {
    // MetaMask would open to be unlocked. Others don't say it
    const { _metamask } = provider as { _metamask?: { isUnlocked?: () => Promise<boolean> } }
    if ((await _metamask?.isUnlocked?.()) === false) return false
    const accounts = await provider.request({ method: 'eth_accounts' })
    return Array.isArray(accounts) && accounts.length > 0
  } catch {
    return false
  }
}

/** For an `img`. The icons of Onboard's modules are the text of an SVG */
export const getWalletIconUrl = (icon: string): string =>
  icon.startsWith('data:image/') ? icon : `data:image/svg+xml;utf8,${encodeURIComponent(icon)}`
