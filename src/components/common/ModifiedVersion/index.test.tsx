import { readFileSync } from 'fs'
import { render } from '@/tests/test-utils'
import { APP_NAME, APP_SUBTITLE } from '@/config/constants'
import ModifiedVersion from '.'

it('says that this is a modified version, and links its license and source', () => {
  const { container, getByText } = render(<ModifiedVersion />)
  expect(container).toHaveTextContent('This is a modified version of Eternal Safe')
  expect(getByText('GPL-3.0')).toHaveAttribute('href', '/LICENSE.txt')
  expect(getByText('Source code')).toHaveAttribute('href', 'https://github.com/biafra23/not-safe')
})

it('has the same name in the web app manifest', () => {
  const manifest = JSON.parse(readFileSync('public/safe.webmanifest', 'utf8'))
  expect(manifest).toMatchObject({ name: APP_NAME, short_name: APP_NAME, description: APP_SUBTITLE })
})
