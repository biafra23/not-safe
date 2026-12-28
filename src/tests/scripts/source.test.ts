import { execFileSync } from 'node:child_process'

const run = (env: object) =>
  execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      "import('./scripts/source.mjs').then((s) => console.log(JSON.stringify(s.getSource())))",
    ],
    { env: { PATH: process.env.PATH, ...env } as unknown as NodeJS.ProcessEnv, stdio: 'pipe' },
  ).toString()

describe('the source that the notice names', () => {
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
})
