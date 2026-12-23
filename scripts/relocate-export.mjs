// Makes the static export in out/ work below any path, so that one upload to Swarm runs both at an origin of
// its own (bzz://<reference>/) and at /bzz/<reference>/ on a node. Run by `yarn build:swarm`.
//
// Next.js fixes its base path at build time. The Swarm build takes a placeholder for it, and here
// - every placeholder in the scripts becomes `self.__BASE__`, which base.js sets from its own URL,
// - every placeholder in the pages becomes a relative URL, because the pages are parsed before any script runs,
// - and so does every absolute path to a directory of public/, which Next.js leaves as it is.

import { readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const PLACEHOLDER = '/__base__'

const PUBLIC = [
  'images',
  'favicons',
  'fonts',
  'signatures',
  'ethswarm',
  'ethswarm-older\\.json',
  'favicon\\.ico',
  'safe\\.webmanifest',
]
// The placeholder or a public path, at the start of a string
const START = `(?:${PLACEHOLDER}(?=[/"'\`?#])|(?=/(?:${PUBLIC.join('|')})(?:[/"'\`?#])))`

const BASE_SCRIPT = `self.__BASE__ = new URL('.', document.currentScript.src).pathname.replace(/\\/+$/, '')
var data = document.getElementById('__NEXT_DATA__')
data.textContent = data.textContent.split('${PLACEHOLDER}').join(self.__BASE__)
`

/** In a script: "/__base__/x" becomes (self.__BASE__+"/x"). */
export const relocateScript = (code) =>
  code
    .replace(new RegExp(`(["'])${START}((?:(?!\\1)[^\\\\\\n])*)\\1`, 'g'), '(self.__BASE__+$1$2$1)')
    .replace(new RegExp(`\`${START}`, 'g'), '`${self.__BASE__}')

/** In a page: "/__base__/x" becomes "../x", with one step up for each directory the page is in. */
export const relocatePage = (html, up) =>
  html
    .replace(new RegExp(`((?:href|src|content|action)=")${START}/?`, 'g'), `$1${up}`)
    .replace('<head>', `<head><script defer src="${up}base.js"></script>`)

export const relocateStyle = (css, up) => css.replace(/url\((['"]?)\/(?!\/)(?:__base__\/)?/g, `url($1${up}`)

const main = () => {
  const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../out')
  const left = []

  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const file = path.join(dir, name)
      if (statSync(file).isDirectory()) {
        walk(file)
        continue
      }
      const relative = path.relative(out, file)
      // What eth2swarm ships finds its files by relative URLs already
      if (relative.startsWith(`ethswarm${path.sep}`)) continue

      const extension = path.extname(name)
      const up = '../'.repeat(relative.split(path.sep).length - 1) || './'
      const relocate = {
        '.js': relocateScript,
        '.html': (html) => relocatePage(html, up),
        '.css': (css) => relocateStyle(css, up),
        '.webmanifest': (json) => json.replaceAll('"/', '"./'),
      }[extension]
      if (!relocate) continue

      const text = relocate(readFileSync(file, 'utf8'))
      writeFileSync(file, text)
      // base.js replaces the ones in the page's JSON
      if (text.replace(/<script id="__NEXT_DATA__".*?<\/script>/s, '').includes(PLACEHOLDER)) left.push(relative)
    }
  }

  walk(out)
  writeFileSync(path.join(out, 'base.js'), BASE_SCRIPT)
  // Nothing links to these: a node answers 404 itself
  for (const name of ['404', '404.html', '_offline']) rmSync(path.join(out, name), { recursive: true, force: true })

  if (left.length) {
    console.error(`${PLACEHOLDER} is still in:\n${left.join('\n')}`)
    process.exit(1)
  }
  console.log('out/ runs below any path now')
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main()
