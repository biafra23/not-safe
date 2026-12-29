import { readFileSync } from 'fs'
import { CodedException, Errors } from '@/services/exceptions'
import { getDataSource, getFeedbackUrl, getPageName, getSystem, getBrowser, getWalletType } from '..'
import { getLastError } from '../lastError'

const DETAILS = {
  component: 'app',
  page: 'balances/index',
  version: '2026-12-28',
  browser: 'Firefox 140',
  os: 'Linux',
  wallet: 'MetaMask',
  source: 'another Swarm node',
  block: '24,000,000 (Dec 28, 2026)',
  error: 'Failed & lost #1',
}

describe('feedback', () => {
  it('names pages from the list of routes only', () => {
    expect(getPageName('/transactions/queue')).toBe('transactions/queue')
    expect(getPageName('/')).toBe('index')
    expect(getPageName('/balances?safe=eth:0x1')).toBe('other')
  })

  it('names the kind of the data source without its address', () => {
    expect(getDataSource('1', 'https://api.gateway.ethswarm.org/', false)).toBe('public Swarm gateway')
    expect(getDataSource('1', 'https://secret.example', false)).toBe('another Swarm node')
    expect(getDataSource('1', 'window.swarm', true)).toBe('Freedom Browser')
    expect(getDataSource('1', undefined, false)).toBe('not connected to Swarm')
    expect(getDataSource('11155111', undefined, false)).toBe('RPC provider (sep)')
    expect(getDataSource('987654321', undefined, false)).toBe('RPC provider (another network)')
  })

  it('names the wallet by its type', () => {
    expect(getWalletType('MetaMask')).toBe('MetaMask')
    expect(getWalletType('Freedom Browser')).toBe('Freedom Browser')
    expect(getWalletType(undefined)).toBe('none connected')
    expect(getWalletType('0x1111111111111111111111111111111111111111')).toBe('other')
    expect(getWalletType('me.eth')).toBe('other')
  })

  it('names browser and system', () => {
    const agent = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605 (KHTML) Version/18.1 Safari/605'
    expect(getBrowser(agent)).toBe('Safari 18')
    expect(getSystem(agent, 0)).toBe('macOS')
    expect(getSystem(agent, 5)).toBe('iPadOS')
  })

  it('fills in fields that the form has', () => {
    const url = new URL(getFeedbackUrl(DETAILS))
    const form = readFileSync('.github/ISSUE_TEMPLATE/feedback.yml', 'utf8')
    expect(url.origin + url.pathname).toBe('https://github.com/biafra23/not-safe/issues/new')
    expect(url.searchParams.get('template')).toBe('feedback.yml')
    for (const [id, value] of Object.entries(DETAILS)) {
      expect(form).toContain(`    id: ${id}\n`)
      expect(url.searchParams.get(id)).toBe(value)
    }
    expect(getFeedbackUrl({ ...DETAILS, error: '' })).not.toContain('error')
  })

  it('remembers the last logged error without what is private', () => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
    new CodedException(Errors._804, new Error('Safe 0x1111111111111111111111111111111111111111 failed')).log()
    expect(getLastError()).toMatch(/^Code 804: /)
    expect(getLastError()).toMatch(/\(Safe \[…\] failed\)$/)
    expect(getLastError()).not.toContain('0x1')
  })
})
