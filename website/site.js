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

// The feedback link: opens the feedback form on GitHub with these details filled in.
// They are in the address of the link, so GitHub gets them with the click, and the public when the issue is submitted.
// Without this script the link works too, without these details.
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

// By the ids of the fields in .github/ISSUE_TEMPLATE/feedback.yml. The page is named without its address, as that can be private
const feedback = document.getElementById('feedback')
const details = {
  page: document.title,
  version: document.querySelector('meta[name="version"]').content,
  browser: browser(navigator.userAgent),
  os: system(navigator.userAgent),
}
for (const [id, value] of Object.entries(details)) feedback.href += `&${id}=${encodeURIComponent(value)}`
document.getElementById('filled-in').hidden = false
