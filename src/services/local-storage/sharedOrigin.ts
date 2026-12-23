/**
 * Whether other sites run on this page's origin: a Swarm node serves every site at `/bzz/<reference>/` of its own
 * origin, and each can read what the others store. So nothing is kept in the browser there, the same rule as
 * eth2swarm's `sharedOrigin` (public/ethswarm/src/node.mjs). At `bzz://<reference>/` a site has its own origin.
 */
export const isSharedOrigin = (pathname: string): boolean => {
  const decoded = pathname.replace(/%([0-7][0-9a-f])/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
  return /(^|\/)bzz\//.test(decoded)
}

/** `localStorage` or `sessionStorage`, or undefined where there is none to use */
export const getBrowserStorage = (name: 'localStorage' | 'sessionStorage'): Storage | undefined => {
  if (typeof window === 'undefined' || isSharedOrigin(window.location.pathname)) return undefined
  return window[name]
}
