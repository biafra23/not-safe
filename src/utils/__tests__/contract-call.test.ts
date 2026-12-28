import { Interface } from 'ethers/lib/utils'
import { decodeCall, encodeCall, isPayableKnown, parseArgument, readFunctions } from '../contract-call'

const parseFunctions = (text: string) => readFunctions(text).functions
const A = '0x1234567890123456789012345678901234567890'
const param = (type: string) => parseFunctions(`f(${type} x)`)[0].inputs[0]

describe('parseFunctions', () => {
  it('reads functions as in Solidity', () => {
    const text = 'function transfer(address to, uint256 value) external returns (bool);\n\nupgradeTo(address impl)'
    expect(parseFunctions(text).map((item) => item.format())).toEqual([
      'transfer(address,uint256)',
      'upgradeTo(address)',
    ])
    expect(parseFunctions('  ')).toEqual([])
  })

  it('reads an ABI, alone, of a compiler, or of one function, and leaves out what changes nothing', () => {
    const f = { type: 'function', name: 'f', inputs: [], outputs: [], stateMutability: 'payable' }
    const abi = [f, f, { ...f, name: 'g', stateMutability: 'view' }, { type: 'receive', stateMutability: 'payable' }]
    for (const json of [abi, { abi }, f]) {
      const functions = parseFunctions(JSON.stringify(json))
      expect(functions.map((item) => [item.format(), item.payable])).toEqual([['f()', true]])
    }
  })

  it('reads functions as they are in the source of a contract', () => {
    const text = `
      /// Swaps; { all }
      function swap(
        address to,
        uint256 amount
      ) external returns (
        uint256
      );
      receive() external payable {}
      fallback() external payable;
      function f(uint256 x)
        public
        returns (uint256) { if (x > 1) { return g(x); } return 2; }
      /* not (this
         one) */ g(uint256 y)
      h()`
    expect(parseFunctions(text).map((item) => item.format())).toEqual([
      ...['swap(address,uint256)', 'f(uint256)', 'g(uint256)', 'h()'],
    ])
    expect(() => parseFunctions('receive() external payable')).toThrow('no function')
    expect(() => parseFunctions('contract A { event X(uint256 a); }')).toThrow('no function')
    expect(() => parseFunctions('[{"type":"receive","stateMutability":"payable"}]')).toThrow('no function')
  })

  it('reads a whole contract or interface, and text that begins within one', () => {
    const names = (text: string) => parseFunctions(text).map((item) => item.format())
    const whole = `
      // SPDX-License-Identifier: MIT
      pragma solidity ^0.8.0;
      import "./A.sol";
      interface IA { function a(address x) external; }
      abstract contract B is A, Ownable {
        uint256 public total = 1;
        mapping(address => uint256) private balances;
        event Paid(address indexed to, uint256 value);
        struct S { uint256 a; }
        modifier only() { require(msg.sender == owner()); _; }
        constructor(address x) A(x) { _pause(); }
        function b(uint256 x) public only { if (x > 1) { c(); } }
        function d(uint8 x) external;
      }`
    expect(names(whole)).toEqual(['a(address)', 'b(uint256)', 'd(uint8)'])
    expect(names('  x = 1;\n}\nfunction b(uint256 x) public { _pause(); }'.slice(8))).toEqual(['b(uint256)'])
  })

  it('reads what is around the arguments, and offers only what can be called', () => {
    const names = (text: string) => parseFunctions(text).map((item) => item.format())
    const body = `
      function a(address payable x) external onlyRole(ADMIN) override(B, C) { s = "https://x"; }
      function b(uint256 x)
        external
        onlyRole(ADMIN)
        payable
      { s = "{"; t = '}'; }
      function _c(address x) internal { x(); }
      function d(uint256 x) private {}
      function () payable {}
      function e(uint256 x) external returns (uint256) {}
      event Paid(uint256 x);`
    expect(names(`contract A is ERC20("a", "b") {${body}}`)).toEqual(['a(address)', 'b(uint256)', 'e(uint256)'])
    expect(names(body)).toEqual(['a(address)', 'b(uint256)', 'e(uint256)'])
    expect(parseFunctions(body).map(({ payable }) => payable)).toEqual([false, true, false])
  })

  it('finds each function, however they are listed', () => {
    const names = (text: string) => parseFunctions(text).map((item) => item.format())
    expect(names('function a(uint256 x)\nb(uint256 x)\nfunction c()')).toEqual(['a(uint256)', 'b(uint256)', 'c()'])
    expect(names('function $a(uint256 x)\nb$c(uint256 x)')).toEqual(['$a(uint256)', 'b$c(uint256)'])
    expect(names('_pause();\n}\nmapping(address => uint256) public x;\nfunction b() public {}')).toEqual(['b()'])
    expect(parseFunctions('function f() external init(payable(msg.sender)) {}')[0].payable).toBe(false)
    expect(names('function get(uint256 id) external returns (\n  tuple(uint256 a, uint256 b) r\n);')).toEqual([
      'get(uint256)',
    ])
    const [guarded] = parseFunctions('function f(uint256 x)\n  external\n  onlyRole(ADMIN)\n  payable;')
    expect(guarded.payable).toBe(true)
    expect(names('a(uint256 x);\nb(uint256 y);\n}\nfunction c() external;')).toEqual([
      'a(uint256)',
      'b(uint256)',
      'c()',
    ])
    expect(names('["function transfer(address to, uint256 v)", "event X(uint256 a)"]')).toEqual([
      'transfer(address,uint256)',
    ])
    expect(names('function a(uint256 x)\nb(uint256 y) payable;\nfunction c()')).toEqual([
      'a(uint256)',
      'b(uint256)',
      'c()',
    ])
    expect(names('  external\n  returns (bool);\n}\ncatch (bytes memory x) {}\n}\nfunction b() external;')).toEqual([
      'b()',
    ])
    expect(readFunctions('_log(string.concat(a, b));\n}\nfunction b() external {}').unread).toEqual([])
    expect(readFunctions('a(IERC20 x);\n}\nfunction b() external;').unread).toEqual(['a'])
    const mixed = ['a(uint256 x)', { type: 'function', name: 'b', inputs: [], stateMutability: 'payable' }]
    expect(names(JSON.stringify(mixed))).toEqual(['a(uint256)', 'b()'])
    expect(isPayableKnown(JSON.stringify(mixed))).toBe(false)
    expect(isPayableKnown(JSON.stringify(mixed.reverse()))).toBe(false)
    expect(isPayableKnown(JSON.stringify({ abi: mixed.slice(0, 1) }))).toBe(true)
    const [locked] = parseFunctions('function f(uint256 x)\n  external\n  lockFor(1 days)\n  payable\n{ }')
    expect(locked.payable).toBe(true)
    expect(readFunctions('_lock(1 days);\n}\nfunction b() external {}').unread).toEqual([])
    expect(() => parseFunctions('the contract is\nbroken')).toThrow('Neither an ABI')
    expect(() => parseFunctions('const abi = [{"type":"function"}]')).toThrow('Neither an ABI')
  })

  it('leaves out what it cannot read, and says so', () => {
    const view = { type: 'function', name: 'v', inputs: [{ type: 'IERC20' }], outputs: [], stateMutability: 'view' }
    const json = JSON.stringify([view, { ...view, name: 'w', inputs: [], stateMutability: 'payable' }])
    expect(readFunctions(json).unread).toEqual([])

    const { functions, unread } = readFunctions(`interface A {
      function g(IERC20 token) external;
      function h(uint256 x) external;
      function i(mapping(address => uint256) storage x) external;
      function j(IERC20 token) external view;
    }`)
    expect(functions.map((item) => item.format())).toEqual(['h(uint256)'])
    expect(unread).toEqual(['g', 'i'])
  })

  it('knows which types there are', () => {
    for (const type of ['uint7', 'uint264', 'int0', 'bytes33', 'bytes0', 'address8', 'IERC20']) {
      expect(() => parseFunctions(`f(${type} x)`)).toThrow()
    }
    expect(parseFunctions('f(uint a, int8 b, bytes32 c, bytes d, uint256[2] e)')).toHaveLength(1)
  })

  it('says what is wrong', () => {
    for (const text of ['transfer', '[{', '{"abi": 1}', 'f(address']) {
      expect(() => parseFunctions(text)).toThrow('Neither an ABI')
    }
    expect(() => parseFunctions('owner() view returns (address)')).toThrow('no function')
    expect(() => parseFunctions('sweep(IERC20[] tokens)')).toThrow('IERC20 is no type of an ABI')
  })
})

describe('parseArgument', () => {
  it.each([
    ['uint256', '115792089237316195423570985008687907853269984665640564039457584007913129639935'],
    ['int8', '-128'],
    ['bytes', '0x'],
    ['bytes4', '0x12345678'],
    ['address', A],
    ['string', ' a "b" '],
    ['bool', 'false'],
    ['uint256[]', '["1","2"]'],
    ['tuple(address to, uint256[2] amounts)[]', `[["${A}",["1","2"]]]`],
  ])('takes %s back from the calldata as it was typed', (type, text) => {
    const [fragment] = parseFunctions(`f(${type} x)`)
    expect(decodeCall(fragment, encodeCall(fragment, [text]))).toEqual([text])
  })

  it('takes a struct with the names of its parts', () => {
    const type = param('tuple(address to, uint256 value)')
    expect(parseArgument(type, `{"value": 1, "to": "${A}"}`)).toEqual([A, '1'])
    expect(() => parseArgument(type, `{"value": 1}`)).toThrow('Needs 2 values')
  })

  it.each([
    ['uint8', '256', 'Not a value of uint8'],
    ['uint8', '-1', 'Not a value'],
    ['uint256', '', 'whole number'],
    ['uint256', '1.5', 'whole number'],
    ['uint256', '1e18', 'whole number'],
    ['address', '0x12', 'Invalid address format'],
    ['address', '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB4', 'Invalid address format'],
    ['address', '0xa0B86991c6218b36c1d19D4a2e9Eb0cE3606eB48', 'checksum'],
    ['bytes', '', '0x for none'],
    ['bytes', '0x1', 'even number'],
    ['bytes4', '0x12', 'Needs 4 bytes'],
    ['bool', '1', 'true or false'],
    ['uint256[]', '1', 'needs a list'],
    ['uint256[]', '1, 2', 'written in JSON'],
    ['uint256[2]', '["1"]', 'Not a value'],
    // Would be another number than the one typed
    ['uint256[]', '[9007199254740993]', 'needs quotes'],
  ])('refuses for %s: %s', (type, text, message) => {
    expect(() => parseArgument(param(type), text)).toThrow(message)
  })
})

describe('decodeCall', () => {
  it('gives nothing for calldata that is not just this call', () => {
    const [fragment] = parseFunctions('f(uint256 x)')
    const data = new Interface([fragment]).encodeFunctionData('f', [1])
    expect(decodeCall(fragment, data)).toEqual(['1'])
    for (const other of ['0x', `${data}00`, `0x12345678${data.slice(10)}`, data.slice(0, -2)]) {
      expect(decodeCall(fragment, other)).toBeUndefined()
    }
  })
})
