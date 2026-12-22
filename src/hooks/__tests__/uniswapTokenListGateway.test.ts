import https from 'https'
import { DEFAULT_IPFS_GATEWAY } from '@/config/constants'
import { resolveTokenListUrl } from '@/utils/tokenListUrl'

// These tests ask the default gateway for real lists, so they run only with `yarn test:gateway`.
// dweb.link has refused such requests since 2026-09-21 (429, with a Sunset header), so they fail.
// The app's own fetch, tried in a browser on 2026-12-22, failed too. Background:
// https://blog.ipfs.tech/2026-08-beyond-sponsored-gateways/
// What the app does with the URLs is tested offline, in useTokens.test.ts and tokenListUrl.test.ts.
const describeLive = process.env.LIVE_GATEWAY_TESTS === 'true' ? describe : describe.skip

const fetchJsonWithRedirects = (
  url: string,
  timeoutMs: number,
  redirectsLeft = 3,
): Promise<Record<string, unknown>> => {
  return new Promise((resolve, reject) => {
    const request = https.get(url, (response) => {
      const statusCode = response.statusCode ?? 0
      const redirectLocation = response.headers.location

      if (statusCode >= 300 && statusCode < 400 && redirectLocation) {
        if (redirectsLeft <= 0) {
          reject(new Error(`Too many redirects while fetching ${url}`))
          return
        }
        response.resume()
        const redirectedUrl = new URL(redirectLocation, url).toString()
        resolve(fetchJsonWithRedirects(redirectedUrl, timeoutMs, redirectsLeft - 1))
        return
      }

      if (statusCode < 200 || statusCode >= 300) {
        response.resume()
        reject(new Error(`Unexpected status code ${statusCode} while fetching ${url}`))
        return
      }

      const chunks: string[] = []
      response.setEncoding('utf8')
      response.on('data', (chunk: string) => chunks.push(chunk))
      response.on('end', () => {
        try {
          resolve(JSON.parse(chunks.join('')) as Record<string, unknown>)
        } catch (error) {
          reject(error)
        }
      })
    })

    request.setTimeout(timeoutMs, () => {
      request.destroy(new Error(`Timed out after ${timeoutMs}ms while fetching ${url}`))
    })
    request.on('error', reject)
  })
}

describeLive('Uniswap token list gateway', () => {
  test('fetches the token list from the default gateway', async () => {
    const body = await fetchJsonWithRedirects(`${DEFAULT_IPFS_GATEWAY}/ipns/tokens.uniswap.org`, 10_000)
    const tokens = (body.tokens ?? []) as unknown[]

    expect(typeof body.name).toBe('string')
    expect(Array.isArray(tokens)).toBe(true)
    expect(tokens.length).toBeGreaterThan(0)
  }, 30_000)
})

describeLive('Custom token list gateway', () => {
  test('resolves and fetches the real custom token list from ipfs://', async () => {
    const customTokenListUrl = 'ipfs://bafybeibfuyyvx5es7eribsgd2u5m2775nhdt53dwnj6sep7ucqjo46rb6q'
    const resolvedUrl = resolveTokenListUrl(customTokenListUrl, DEFAULT_IPFS_GATEWAY)

    const body = await fetchJsonWithRedirects(resolvedUrl!, 20_000)
    const tokens = (body.tokens ?? []) as unknown[]

    expect(typeof body.name).toBe('string')
    expect(Array.isArray(tokens)).toBe(true)
    expect(tokens.length).toBeGreaterThan(0)
  }, 45_000)
})
