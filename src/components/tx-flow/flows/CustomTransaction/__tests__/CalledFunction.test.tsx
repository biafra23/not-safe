import { render, screen } from '@/tests/test-utils'
import { hexZeroPad } from 'ethers/lib/utils'
import { encodeCall, readFunctions } from '@/utils/contract-call'
import { CalledFunction, EMPTY_FUNCTION } from '../ContractFunction'

describe('CalledFunction', () => {
  const functionAbi = 'transfer(address to, uint256 value)'
  const to = hexZeroPad('0x01', 20)
  const calldata = encodeCall(readFunctions(functionAbi).functions[0], [to, '5'])

  it('shows what is in the calldata, whatever was typed, with the types', () => {
    render(<CalledFunction value={{ ...EMPTY_FUNCTION, functionAbi, functionArgs: [to, '6'] }} calldata={calldata} />)
    expect(screen.getByText('transfer(address,uint256)')).toBeInTheDocument()
    expect(screen.getAllByTestId('argument').map((item) => item.textContent)).toEqual([
      `address to${to}`,
      'uint256 value5',
    ])
  })

  it('shows nothing for calldata that is not just this call', () => {
    for (const data of ['0x', '0x1234', `${calldata}00`]) {
      const { container } = render(<CalledFunction value={{ ...EMPTY_FUNCTION, functionAbi }} calldata={data} />)
      expect(container).toBeEmptyDOMElement()
    }
  })
})
