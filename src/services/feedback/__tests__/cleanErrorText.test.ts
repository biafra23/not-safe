import { cleanErrorText } from '../cleanErrorText'

const ADDRESS = '0x1111111111111111111111111111111111111111'

describe('cleanErrorText', () => {
  it.each([
    ['Failed to fetch', 'Failed to fetch'],
    ["The wallet doesn't answer. Please try again!", "The wallet doesn't answer. Please try again!"],
    ['Code 814: Error estimating gas (execution reverted)', 'Code 814: Error estimating gas (execution reverted)'],
    ['HTTP 404 (Not Found)', 'HTTP 404 (Not Found)'],
    ['Internal server error', 'Internal server error'],
    ['The Swarm node does not answer', 'The Swarm node does not answer'],
    ['execution reverted: GS013', 'execution reverted: GS013'],
    ['Minified React error #31; visit', 'Minified React error #31; visit'],
    ['Error: 1000 USDC could not be sent', 'Error: […] USDC could not be sent'],
    ["The user's node doesn't answer", "The user's node doesn't answer"],
    ['CALL_EXCEPTION: missing revert data', 'CALL_EXCEPTION: missing revert data'],
    ['Zeitüberschreitung der Anfrage', 'Zeitüberschreitung der Anfrage'],
  ])('keeps plain words and the codes of errors: %s', (text, expected) => {
    expect(cleanErrorText(text)).toBe(expected)
  })

  it.each([
    ['an address', `Safe ${ADDRESS} not found`, 'Safe […] not found'],
    ['an address with a network', `Safe eth:${ADDRESS}, not found`, 'Safe […] not found'],
    ['a hash without 0x', `Read ${'ab'.repeat(32)} failed`, 'Read […] failed'],
    ['a hash of letters only', `Read ${'abcdef'.repeat(11)} failed`, 'Read […] failed'],
    ['calldata', 'Call with 0xa9059cbb failed', 'Call with […] failed'],
    ['an amount', 'Sending 100 USDC or 1.5 ETH or 1,000 DAI failed', 'Sending […] USDC or […] ETH or […] DAI failed'],
    ['a nonce', 'Nonce 12345 is too low', 'Nonce […] is too low'],
    ['a link', 'Fetching https://user:pass@node.example:1633/bzz/abc/?tx=eyJ failed', 'Fetching […] failed'],
    ['a Swarm reference', 'Opening bzz://abcdef failed', 'Opening […] failed'],
    ['a host', 'connect to my-node.local failed', 'connect to […] failed'],
    ['an IP address and port', 'connect to 192.168.1.5:1633 or [fe80::1]:80 failed', 'connect to […] or […] failed'],
    ['an ENS name', 'someone.eth has no address', '[…] has no address'],
    ['what is in quotes', 'No entry "Mum and Dad" or `Savings` or \'My Safe\' found', 'No entry […] found'],
    ['quotes with an apostrophe', "No entry 'Alice's secret Safe' found", 'No entry […] found'],
    ['quotes that do not pair up', 'could not read 5" tall "Mum Dad" now', 'could not read […] now'],
    ['the time zone', 'block 26000000 (Dec 23, 2026, 5:26 AM PST) is missing', 'block […] is missing'],
    ['a host without a dot', 'getaddrinfo ENOTFOUND nas now', 'getaddrinfo ENOTFOUND […] now'],
    ['a host with a hyphen', 'connect to my-node failed', 'connect to […] failed'],
    ['quotes that are not closed', 'No entry "Mum and Dad', 'No entry […]'],
    ['a request', 'Failed: {"method":"eth_call","params":[{"to":"0x1"}]} try again', 'Failed: […] try again'],
    ['a request that is cut', 'Failed: {"method": personal sign, please', 'Failed: […]'],
    ['values', `cannot estimate (reason=no funds, to=${ADDRESS})`, 'cannot estimate […] funds, […]'],
    ['a mail address', 'Ask me@example.org now', 'Ask […] now'],
    ['a path', 'Not in /home/me/keys or C:\\Users\\me now', 'Not in […] or […] now'],
  ])('leaves out %s', (_, text, expected) => {
    expect(cleanErrorText(text)).toBe(expected)
  })

  it('is short, and empty where nothing is left', () => {
    expect(cleanErrorText('word '.repeat(1_000))).toHaveLength(301)
    expect(cleanErrorText(`${ADDRESS} 123`)).toBe('')
    expect(cleanErrorText('')).toBe('')
  })
})
