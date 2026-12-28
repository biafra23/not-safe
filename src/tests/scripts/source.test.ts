import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import packageJson from '../../../package.json'
import { REPO_URL } from '@/config/constants'

const PRINT = "import('./scripts/source.mjs').then((s) => console.log(JSON.stringify(s.getSource())))"

const run = (env: object, cwd = process.cwd()): string =>
  execFileSync(process.execPath, ['--input-type=module', '-e', PRINT], {
    cwd,
    env: { PATH: process.env.PATH, TZ: process.env.TZ, ...env } as unknown as NodeJS.ProcessEnv,
    stdio: 'pipe',
  }).toString()

describe('the source that the notice names', () => {
  it('is looked for in the repository that is linked', () => {
    expect(packageJson.homepage).toBe(REPO_URL)
  })

  it('is what is set, and can be no commit', () => {
    const date = { NEXT_PUBLIC_RELEASE_DATE: '2026-12-28' }
    expect(JSON.parse(run({ ...date, NEXT_PUBLIC_SOURCE_COMMIT: 'v2' }))).toEqual({ date: '2026-12-28', commit: 'v2' })
    expect(JSON.parse(run({ ...date, NEXT_PUBLIC_SOURCE_COMMIT: '' }))).toEqual({ date: '2026-12-28', commit: '' })
  })

  it('stops the build where it makes no sense', () => {
    expect(() => run({ NEXT_PUBLIC_RELEASE_DATE: 'soon' })).toThrow('such as 2026-12-28')
    expect(() => run({ NEXT_PUBLIC_RELEASE_DATE: '2026-12-28', NEXT_PUBLIC_SOURCE_COMMIT: 'a b' })).toThrow('no commit')
    // Without git
    expect(() => run({ PATH: '', NEXT_PUBLIC_IS_PRODUCTION: 'true' })).toThrow('such as 2026-12-28')
  })

  describe('in a repository', () => {
    let dir: string
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' }).toString().trim()
    const get = (env = {}) => JSON.parse(run(env, dir))

    beforeEach(() => {
      dir = mkdtempSync(path.join(tmpdir(), 'source-'))
      mkdirSync(path.join(dir, 'scripts'))
      copyFileSync('scripts/source.mjs', path.join(dir, 'scripts/source.mjs'))
      copyFileSync('package.json', path.join(dir, 'package.json'))
      git('init', '-q')
      git('add', '.')
      const who = ['-c', 'user.name=a', '-c', 'user.email=a@example.com', '-c', 'commit.gpgsign=false']
      git(...who, 'commit', '-qm', 'a')
    })

    afterEach(() => rmSync(dir, { recursive: true, force: true }))

    const fetched = (url: string) => {
      git('remote', 'add', 'other', url)
      git('update-ref', 'refs/remotes/other/main', 'HEAD')
      return get().commit
    }

    it.each([
      `${REPO_URL}.git`,
      REPO_URL.toUpperCase().replace('HTTPS', 'https'),
      'git@github.com:biafra23/not-safe.git',
    ])('names a commit of %s', (url) => expect(fetched(url)).toBe(git('rev-parse', 'HEAD')))

    it.each(['https://gitlab.com/biafra23/not-safe', 'https://github.com/xbiafra23/not-safe'])(
      'names no commit that only %s has',
      (url) => expect(fetched(url)).toBe(''),
    )

    it('names no commit that was not pushed, not even with a tag', () => {
      git('tag', 'v3')
      expect(get().commit).toBe('')
    })

    it('names the commit of a workflow of the repository only', () => {
      const commit = git('rev-parse', 'HEAD')
      const env = { GITHUB_ACTIONS: 'true', GITHUB_SHA: commit, GITHUB_REPOSITORY: 'biafra23/not-safe' }
      expect(get(env).commit).toBe(commit)
      expect(get({ ...env, GITHUB_REPOSITORY: 'someone/not-safe' }).commit).toBe('')
    })

    it('is dated today and names no commit where something is changed', () => {
      git('update-ref', 'refs/remotes/other/main', 'HEAD')
      git('remote', 'add', 'other', REPO_URL)
      writeFileSync(path.join(dir, 'new.txt'), '')
      expect(get()).toEqual({ date: new Date().toLocaleDateString('sv'), commit: '' })
    })
  })
})
