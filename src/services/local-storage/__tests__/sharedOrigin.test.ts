import { isSharedOrigin } from '../sharedOrigin'

const ref = 'a'.repeat(64)

describe('isSharedOrigin', () => {
  it.each([`/bzz/${ref}/`, `/bzz/${ref}/welcome/`, `/v1/bzz/${ref}/`, `/%62zz/${ref}/`, `/bzz%2F${ref}/`])(
    'is true for a site a node serves at %s',
    (pathname) => expect(isSharedOrigin(pathname)).toBe(true),
  )

  it.each(['/', '/balances/', '/bzz', '/mybzz/x'])('is false at %s', (pathname) =>
    expect(isSharedOrigin(pathname)).toBe(false),
  )
})
