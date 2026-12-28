// The light switch: without a choice, the page follows the system's light or dark setting.
// The choice lasts until the page is loaded again: nothing is stored.
const root = document.documentElement
const button = document.getElementById('lights')
const dark = matchMedia('(prefers-color-scheme: dark)')

const isOff = () => (root.dataset.lights ? root.dataset.lights === 'off' : dark.matches)
const label = () => (button.textContent = isOff() ? 'Turn the lights on' : 'Turn the lights off')

button.addEventListener('click', () => {
  root.dataset.lights = isOff() ? 'on' : 'off'
  label()
})
dark.addEventListener('change', label)
label()
button.hidden = false

// The feedback link: opens a new issue on GitHub with these details filled in.
// They are in the address of the link, so GitHub gets them with the click, and the public when the issue is submitted.
// Without this script the link works too, with an empty issue.
const BROWSERS = [
  // Most browsers name others too, so the order matters
  ['Edge', /Edg(?:e|A|iOS)?\/([\d.]+)/],
  ['Opera', /(?:OPR|OPiOS|OPT)\/([\d.]+)/],
  ['Samsung Internet', /SamsungBrowser\/([\d.]+)/],
  ['Firefox', /(?:Firefox|FxiOS)\/([\d.]+)/],
  ['Chrome or Chromium', /(?:Chrome|CriOS)\/([\d.]+)/],
  ['Safari', /Version\/([\d.]+).*Safari\//],
]
// No versions: most browsers report a fixed one
const SYSTEMS = [
  ['Android', /Android/],
  ['iOS', /iPhone|iPad|iPod/],
  ['ChromeOS', /CrOS/],
  ['Windows', /Windows/],
  ['macOS', /Macintosh/],
  ['Linux', /Linux/],
]

const browser = (agent) => {
  for (const [name, pattern] of BROWSERS) {
    const version = pattern.exec(agent)?.[1]
    if (version) return `${name} ${version.split('.')[0]}`
  }
  return 'unknown'
}
const system = (agent) => {
  const name = SYSTEMS.find(([, pattern]) => pattern.test(agent))?.[0] ?? 'unknown'
  // An iPad says that it is a Mac, but no Mac has a touch screen
  return name === 'macOS' && navigator.maxTouchPoints > 1 ? 'iPadOS' : name
}
// Without the query and the fragment. Of other hosts only a Swarm reference is named, as the rest can be private.
// A longer reference is one to encrypted data and holds its key
const PUBLIC_HOSTS = /(^|\.)(eth|eth\.limo|eth\.link|github\.io|ethswarm\.org|bzz\.link)$/
const page = () => {
  const { protocol, hostname, pathname } = location
  if (protocol === 'bzz:' || PUBLIC_HOSTS.test(hostname)) return `${protocol}//${hostname}${pathname}`
  const swarm = /^\/bzz\/[^/]+\//.exec(pathname)?.[0]
  return swarm ? `${swarm} on another host` : 'a copy on another host'
}

const feedback = document.getElementById('feedback')
const fillIn = () => {
  const url = new URL(feedback.href)
  const body = [
    '**What happened, or what would you like?**',
    '',
    '',
    '',
    '**Details** (filled in by the website, please delete what you don’t want to share)',
    `- Page: ${page().replace(/[\da-f]{65,}/gi, '(encrypted)')}`,
    `- Website version: ${document.querySelector('meta[name="version"]').content}`,
    `- Browser: ${browser(navigator.userAgent)}`,
    `- System: ${system(navigator.userAgent)}`,
    `- Window: ${innerWidth} × ${innerHeight}`,
    '',
    'Issues are public. Please report security problems at https://github.com/biafra23/not-safe/security/advisories/new instead.',
  ]
  url.search = `?title=${encodeURIComponent('Website: ')}&body=${encodeURIComponent(body.join('\n'))}`
  feedback.href = url.href
}
// Also before the link is copied or opened in a new tab
for (const event of ['pointerdown', 'focus', 'click', 'contextmenu']) feedback.addEventListener(event, fillIn)
fillIn()
document.getElementById('filled-in').hidden = false
