import { type ReactElement, useMemo, useState } from 'react'
import { MenuItem, Stack, TextField } from '@mui/material'
import type { FunctionFragment } from 'ethers/lib/utils'
import ErrorMessage from '@/components/tx/ErrorMessage'
import useAsync from '@/hooks/useAsync'
import { useMultiWeb3ReadOnly } from '@/hooks/wallets/web3'
import { decodeCall, encodeCall, parseArgument, parseFunctions } from '@/utils/contract-call'
import { getNewImplementation } from '@/utils/proxy'
import { isValidAddress } from '@/utils/validation'

export type ContractFunctionValue = {
  /** An ABI, or functions as in Solidity */
  functionAbi: string
  /** Which of its functions, without the names of the arguments */
  functionSignature: string
  functionArgs: string[]
}

type Built = {
  functions: FunctionFragment[]
  fragment?: FunctionFragment
  /** Undefined until all arguments are right */
  calldata?: string
  error?: string
}

/** The call that the user has put together so far */
export const buildCall = ({ functionAbi, functionSignature, functionArgs }: ContractFunctionValue): Built => {
  let functions: FunctionFragment[]
  try {
    functions = parseFunctions(functionAbi)
  } catch (e) {
    return { functions: [], error: (e as Error).message }
  }
  const fragment = functions.length === 1 ? functions[0] : functions.find((item) => item.format() === functionSignature)
  if (!fragment) return { functions }
  try {
    return { functions, fragment, calldata: encodeCall(fragment, functionArgs) }
  } catch {
    return { functions, fragment }
  }
}

const getArgumentError = (fragment: FunctionFragment, i: number, text: string): string | undefined => {
  try {
    parseArgument(fragment.inputs[i], text)
  } catch (e) {
    return (e as Error).message
  }
}

/** An upgrade to an address without a contract leaves the proxy without code */
const ImplementationCheck = ({ address }: { address: string }): ReactElement | null => {
  const provider = useMultiWeb3ReadOnly()
  const [code, error] = useAsync(() => provider?.getCode(address), [provider, address])

  if (error) {
    return (
      <ErrorMessage level="warning">Not checked whether there is a contract at the new implementation.</ErrorMessage>
    )
  }
  if (code !== '0x') return null
  return <ErrorMessage>There is no contract at the new implementation {address}.</ErrorMessage>
}

/** Fields for a function of a contract and its arguments, which make the calldata */
const ContractFunction = ({
  value,
  onChange,
}: {
  value: ContractFunctionValue
  onChange: (value: ContractFunctionValue) => void
}): ReactElement => {
  const { functions, fragment, error } = useMemo(() => buildCall(value), [value])
  const [touched, setTouched] = useState<Record<string, boolean>>({})
  const implementation = fragment && getNewImplementation(fragment, value.functionArgs)

  const onArgument = (i: number, text: string) => {
    const functionArgs = fragment?.inputs.map((_, at) => (at === i ? text : value.functionArgs[at] ?? '')) ?? []
    onChange({ ...value, functionArgs })
  }

  const onFunction = (functionSignature: string) => {
    const next = functions.find((item) => item.format() === functionSignature)
    // Arguments stay only where they mean the same, or were filled in before a function was chosen
    const isSame = (i: number) => !fragment || fragment.inputs[i]?.format('full') === next?.inputs[i]?.format('full')
    onChange({
      ...value,
      functionSignature,
      functionArgs: value.functionArgs.map((text, i) => (isSame(i) ? text : '')),
    })
  }

  return (
    <Stack gap={2} mt={2}>
      <TextField
        label="ABI or function (optional)"
        placeholder="upgradeTo(address newImplementation)"
        value={value.functionAbi}
        onChange={(e) => onChange({ functionAbi: e.target.value, functionSignature: '', functionArgs: [] })}
        error={!!error}
        helperText={error ?? 'Makes the calldata from the arguments of a function'}
        multiline
        maxRows={6}
        fullWidth
      />

      {functions.length > 1 && (
        <TextField
          select
          label="Function"
          value={fragment?.format() ?? ''}
          onChange={(e) => onFunction(e.target.value)}
          fullWidth
        >
          {functions.map((item) => (
            <MenuItem key={item.format()} value={item.format()}>
              {item.format()}
            </MenuItem>
          ))}
        </TextField>
      )}

      {fragment?.inputs.map((param, i) => {
        const key = `${fragment.format()}-${i}`
        const text = value.functionArgs[i] ?? ''
        const problem = touched[key] || text ? getArgumentError(fragment, i, text) : undefined
        return (
          <TextField
            key={key}
            label={param.format('full')}
            value={text}
            onChange={(e) => onArgument(i, e.target.value)}
            onBlur={() => setTouched((prev) => ({ ...prev, [key]: true }))}
            error={!!problem}
            helperText={problem}
            fullWidth
          />
        )
      })}

      {implementation && isValidAddress(implementation) && <ImplementationCheck address={implementation} />}
    </Stack>
  )
}

/** The function and the arguments that are in the calldata itself, whatever was typed to make it */
export const getCalledFunction = (
  value: ContractFunctionValue,
  calldata: string,
): { fragment: FunctionFragment; args: string[] } | undefined => {
  const { fragment } = buildCall(value)
  const args = fragment && decodeCall(fragment, calldata)
  return args && { fragment, args }
}

export default ContractFunction
