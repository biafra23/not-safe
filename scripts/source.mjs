// The date and the commit that the app's notice names. A copy on Swarm or IPFS cannot be corrected afterwards.

import { execFileSync } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

const REPO = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).homepage

/** Null where it fails, as without git or a repository */
const git = (...args) => {
  try {
    return execFileSync('git', args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'], timeout: 60_000 })
      .toString()
      .trim()
  } catch {
    return null
  }
}

/** Whether these files are a repository of their own, and not only inside another one */
const isOwnRepository = () => {
  const top = git('rev-parse', '--show-toplevel')
  return !!top && realpathSync(top) === realpathSync(ROOT)
}

/** `owner/name` of a repository on GitHub, by its address for HTTPS or SSH */
const getGitHubPath = (url) =>
  /^(?:https:\/\/(?:[^/@]+@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([^/]+\/[^/]+?)(?:\.git)?\/?$/i
    .exec(url || '')?.[1]
    .toLowerCase()

/** Whether the commit is in the repository that the notice links, as far as is known here */
const isPublished = (commit, env) => {
  const repo = getGitHubPath(REPO)
  if (env.GITHUB_ACTIONS === 'true') {
    return env.GITHUB_SHA === commit && env.GITHUB_REPOSITORY?.toLowerCase() === repo
  }
  return (git('remote') || '')
    .split('\n')
    .filter((name) => name && getGitHubPath(git('remote', 'get-url', name)) === repo)
    .some(
      (name) =>
        git('for-each-ref', '--contains', commit, `refs/remotes/${name}`) ||
        // The clone of a tag has no branches of the remote
        git('ls-remote', '--tags', name)?.includes(commit),
    )
}

const findSource = (env) => {
  if (!isOwnRepository()) return { date: '', commit: '' }
  // What is not committed was changed today. In Swedish a date is written as 2026-12-28
  if (git('status', '--porcelain') !== '') return { date: new Date().toLocaleDateString('sv'), commit: '' }
  const commit = git('rev-parse', 'HEAD') || ''
  return {
    date: git('log', '-1', '--no-show-signature', '--format=%cd', '--date=short') || '',
    commit: commit && isPublished(commit, env) ? commit : '',
  }
}

/** `NEXT_PUBLIC_RELEASE_DATE` and `NEXT_PUBLIC_SOURCE_COMMIT` where they are set, the latter also to nothing */
export const getSource = (env = process.env) => {
  const found = findSource(env)
  const date = env.NEXT_PUBLIC_RELEASE_DATE || found.date
  const commit = env.NEXT_PUBLIC_SOURCE_COMMIT ?? found.commit

  if (date ? !/^\d{4}-\d\d-\d\d$/.test(date) : env.NEXT_PUBLIC_IS_PRODUCTION === 'true') {
    throw new Error(`NEXT_PUBLIC_RELEASE_DATE has to be a date such as 2026-12-28, not "${date}"`)
  }
  if (!/^[\w.-]*$/.test(commit)) throw new Error(`NEXT_PUBLIC_SOURCE_COMMIT is no commit or tag: "${commit}"`)
  if (!commit && env.NEXT_PUBLIC_IS_PRODUCTION === 'true') {
    console.warn('The notice links the repository, not a commit: what is built is not committed, or not pushed')
  }
  return { date, commit }
}
