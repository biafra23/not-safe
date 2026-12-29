import { AppRoutes } from '@/config/routes'
import chains from '@/config/chains'
import { RELEASE_DATE, REPO_FEEDBACK_URL, SOURCE_COMMIT } from '@/config/constants'
import { formatBlock } from '@/services/ethswarm/format'
import { isSwarmChain, SWARM_GATEWAY } from '@/services/ethswarm'

/** By the ids of the form's fields, in its order */
export type FeedbackDetails = {
  component: string
  page: string
  version: string
  browser: string
  os: string
  wallet: string
  source: string
  block: string
  error: string
}

const toPageNames = (routes: object, group = ''): Array<[path: string, name: string]> =>
  Object.entries(routes).flatMap(([key, route]) =>
    typeof route === 'string' ? [[route, group + key]] : toPageNames(route, `${group}${key}/`),
  )
const PAGE_NAMES = new Map(toPageNames(AppRoutes))

/** Of the app's own list. The address of a page can have a Safe, a transaction or a whole Smart Link in it */
export const getPageName = (pathname: string): string => PAGE_NAMES.get(pathname) ?? 'other'

export const getVersion = (): string =>
  [RELEASE_DATE, SOURCE_COMMIT && `commit ${SOURCE_COMMIT}`].filter(Boolean).join(', ')

// Most browsers name others too, so the order matters. The same as in website/site.js
const BROWSERS: Array<[name: string, pattern: RegExp]> = [
  ['Edge', /Edg(?:e|A|iOS)?\/([\d.]+)/],
  ['Opera', /(?:OPR|OPiOS|OPT)\/([\d.]+)/],
  ['Samsung Internet', /SamsungBrowser\/([\d.]+)/],
  ['Firefox', /(?:Firefox|FxiOS)\/([\d.]+)/],
  ['Chrome or Chromium', /(?:Chrome|CriOS)\/([\d.]+)/],
  ['Safari', /Version\/([\d.]+).*Safari\//],
]
// No versions: most browsers report a fixed one
const SYSTEMS: Array<[name: string, pattern: RegExp]> = [
  ['Android', /Android/],
  ['iOS', /iPhone|iPad|iPod/],
  ['ChromeOS', /CrOS/],
  ['Windows', /Windows/],
  ['macOS', /Macintosh/],
  ['Linux', /Linux/],
]

export const getBrowser = (agent: string): string => {
  for (const [name, pattern] of BROWSERS) {
    const version = pattern.exec(agent)?.[1]
    if (version) return `${name} ${version.split('.')[0]}`
  }
  return 'unknown'
}

export const getSystem = (agent: string, touchPoints: number): string => {
  const name = SYSTEMS.find(([, pattern]) => pattern.test(agent))?.[0] ?? 'unknown'
  // An iPad says that it is a Mac, but no Mac has a touch screen
  return name === 'macOS' && touchPoints > 1 ? 'iPadOS' : name
}

/** The name a wallet gives itself. One that is no plain name is not passed on */
export const getWalletType = (label: string | undefined): string => {
  if (!label) return 'none connected'
  return /^\p{L}[\p{L}\d]{0,19}(?: [\p{L}\d]{1,20}){0,3}$/u.test(label) ? label : 'other'
}

/** What kind of source it is. A node can be the user's own or the one that the page came from, which can be anyone's. The address of a node is not passed on, nor that a network was added by the user */
export const getDataSource = (chainId: string, node: string | undefined, isFreedom: boolean): string => {
  if (!isSwarmChain(chainId)) {
    const network = Object.keys(chains).find((name) => chains[name] === chainId)
    return `RPC provider (${network ?? 'another network'})`
  }
  if (isFreedom) return 'Freedom Browser'
  if (!node) return 'not connected to Swarm'
  return node.replace(/\/+$/, '') === SWARM_GATEWAY ? 'public Swarm gateway' : 'another Swarm node'
}

/** In UTC, as the user's own time zone tells where they are */
export const getBlock = ({ block, timestamp }: { block: number; timestamp: number }): string =>
  `${formatBlock(block)} (${new Date(timestamp * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC)`

export const getFeedbackUrl = (details: FeedbackDetails): string => {
  const url = new URL(REPO_FEEDBACK_URL)
  for (const [id, value] of Object.entries(details)) {
    if (value) url.searchParams.set(id, value)
  }
  return url.toString()
}
