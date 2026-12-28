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
