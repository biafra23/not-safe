// The date and the commit that the app's notice names. A copy on Swarm or IPFS cannot be corrected afterwards.

import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

/** Nothing where there is no git, or no repository */
const git = (...args) => {
  try {
    return execFileSync('git', args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim()
  } catch {
    return ''
  }
}

/** Whether these files are a repository of their own, and not only inside another one */
const isOwnRepository = () => {
  const top = git('rev-parse', '--show-toplevel')
  return !!top && realpathSync(top) === realpathSync(ROOT)
}

/** The commit, if it is exactly what is built and others can get it */
const findCommit = () => {
  if (git('status', '--porcelain')) return ''
  return git('for-each-ref', '--contains', 'HEAD', 'refs/remotes', 'refs/tags') ? git('rev-parse', 'HEAD') : ''
}

/** `NEXT_PUBLIC_RELEASE_DATE` and `NEXT_PUBLIC_SOURCE_COMMIT` where they are set, the latter also to nothing */
export const getSource = (env = process.env) => {
  const isOwn = isOwnRepository()
  const date =
    env.NEXT_PUBLIC_RELEASE_DATE ||
    (isOwn ? git('log', '-1', '--no-show-signature', '--format=%cd', '--date=short') : '')
  const commit = env.NEXT_PUBLIC_SOURCE_COMMIT ?? (isOwn ? findCommit() : '')

  if (date ? !/^\d{4}-\d\d-\d\d$/.test(date) : env.NEXT_PUBLIC_IS_PRODUCTION === 'true') {
    throw new Error(`NEXT_PUBLIC_RELEASE_DATE has to be a date such as 2026-12-28, not "${date}"`)
  }
  if (!/^[\w.-]*$/.test(commit)) throw new Error(`NEXT_PUBLIC_SOURCE_COMMIT is no commit or tag: "${commit}"`)
  if (!commit && env.NEXT_PUBLIC_IS_PRODUCTION === 'true') {
    console.warn('The notice links the repository, not a commit: what is built is not committed, or not pushed')
  }
  return { date, commit }
}
