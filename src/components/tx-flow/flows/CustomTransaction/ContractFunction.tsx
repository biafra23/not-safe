import { memo, type ReactElement, useMemo, useState } from 'react'
import { MenuItem, Stack, TextField, Typography } from '@mui/material'
import { Fragment, type FunctionFragment, type ParamType } from 'ethers/lib/utils'
import ErrorMessage from '@/components/tx/ErrorMessage'
import FieldsGrid from '@/components/tx/FieldsGrid'
import useAsync from '@/hooks/useAsync'
import { useMultiWeb3ReadOnly } from '@/hooks/wallets/web3'
import { decodeCall, encodeCall, parseArgument, readFunctions } from '@/utils/contract-call'
import { getNewImplementation } from '@/utils/proxy'
import { isValidAddress } from '@/utils/validation'

export type ContractFunctionValue = {
  /** An ABI, or functions as in Solidity */
  functionAbi: string
  /** Which of its functions, without the names of the arguments */
  functionSignature: string
  functionArgs: string[]
  /** The function that these were filled in for */
  functionOfArgs?: string
}

export const EMPTY_FUNCTION: ContractFunctionValue = {
  functionAbi: '',
  functionSignature: '',
  functionArgs: [],
  functionOfArgs: '',
}

type Built = {
  functions: FunctionFragment[]
  /** Names of those that cannot be read */
  unread?: string[]
  fragment?: FunctionFragment
  /** Undefined until all arguments are right */
  calldata?: string
  error?: string
}

/** The call that the user has put together so far */
export const buildCall = ({ functionAbi, functionSignature, functionArgs }: ContractFunctionValue): Built => {
  let functions: FunctionFragment[]
  let unread: string[]
  try {
    ;({ functions, unread } = readFunctions(functionAbi))
  } catch (e) {
    return { functions: [], error: (e as Error).message }
  }
  const fragment = functions.length === 1 ? functions[0] : functions.find((item) => item.format() === functionSignature)
  if (!fragment) return { functions, unread }
  try {
    return { functions, unread, fragment, calldata: encodeCall(fragment, functionArgs) }
  } catch {
    return { functions, unread, fragment }
  }
}

const getArgumentError = (fragment: FunctionFragment, i: number, text: string): string | undefined => {
  try {
    parseArgument(fragment.inputs[i], text)
  } catch (e) {
    return (e as Error).message
  }
}

/** An upgrade to an address without a contract can leave the proxy without code. Says so, or that it is not known */
export const ImplementationCheck = ({ address }: { address: string }): ReactElement | null => {
  const provider = useMultiWeb3ReadOnly()
  const [code, error, isLoading] = useAsync(() => provider?.getCode(address), [provider, address])

  if (code === undefined) {
    return (
      <ErrorMessage level="warning" error={error}>
        {isLoading ? 'Checking' : 'Not checked'} whether there is a contract at the new implementation {address}.
      </ErrorMessage>
    )
  }
  return code === '0x' ? <ErrorMessage>There is no contract at the new implementation {address}.</ErrorMessage> : null
}

/** With the names of a struct's parts, without its own */
const getFullType = (param: ParamType): string => {
  const full = param.format('full')
  return param.name ? full.slice(0, -param.name.length - 1) : full
}

/** JSON allows names that ethers does not read back */
const readFunction = (text: string): FunctionFragment | undefined => {
  try {
    return Fragment.from(text) as FunctionFragment
  } catch {}
}

/** Fields for a function of a contract and its arguments, which make the calldata */
const ContractFunction = ({
  value,
  onChange,
}: {
  value: ContractFunctionValue
  onChange: (value: ContractFunctionValue) => void
}): ReactElement => {
  const { functions, unread, fragment, error } = useMemo(() => buildCall(value), [value])
  const [touched, setTouched] = useState<Record<string, boolean>>({})
  const implementation = fragment && getNewImplementation(fragment, value.functionArgs)

  const onArgument = (i: number, text: string) => {
    const functionArgs = fragment?.inputs.map((_, at) => (at === i ? text : value.functionArgs[at] ?? '')) ?? []
    onChange({ ...value, functionArgs, functionOfArgs: fragment?.format('full') })
  }

  /** Arguments stay only where they mean the same, which without a name nothing says. While no function is complete, they wait for the next one */
  const keepArguments = (next: FunctionFragment | undefined) => {
    const { functionArgs, functionOfArgs } = value
    if (!next || !functionOfArgs) return { functionArgs: next ? [] : functionArgs, functionOfArgs }
    const last = readFunction(functionOfArgs)
    const isSameFunction = last?.format() === next.format()
    const [from, to] = [last?.inputs ?? [], next.inputs]
    const isSame = (i: number) => {
      const [before, now] = [from[i], to[i]]
      if (!before || !now) return false
      if (before.format('full') === now.format('full')) return isSameFunction || !!now.name
      // It can have another name now, but not that of another argument, and a struct the same parts
      const isTaken =
        to.some(({ name }) => name && name === before.name) || from.some(({ name }) => name && name === now.name)
      return isSameFunction && !isTaken && getFullType(before) === getFullType(now)
    }
    // Still of the function that they were typed for, as the text can change letter by letter
    return { functionArgs: functionArgs.map((text, i) => (isSame(i) ? text : '')), functionOfArgs }
  }

  const onFunction = (functionSignature: string) => {
    const next = functions.find((item) => item.format() === functionSignature)
    onChange({ ...value, functionSignature, ...keepArguments(next) })
  }

  const onText = (functionAbi: string) => {
    const next = { ...value, functionAbi }
    // While it is typed there is no function for a moment
    const built = buildCall(next)
    onChange(functionAbi.trim() ? { ...next, ...keepArguments(built.fragment) } : EMPTY_FUNCTION)
  }

  return (
    <Stack gap={2} mt={2}>
      <TextField
        label="ABI or function (optional)"
        placeholder="upgradeTo(address newImplementation)"
        value={value.functionAbi}
        onChange={(e) => onText(e.target.value)}
        error={!!error}
        helperText={
          error ??
          (unread?.length
            ? `Left out, as their arguments cannot be read: ${unread.join(', ')}`
            : 'Makes the calldata from the arguments of a function')
        }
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

/**
 * The function that the calldata calls, for the review. The names of its arguments come from the pasted text, so they
 * stand apart from the app's own fields, with their types
 */
export const CalledFunction = ({
  value,
  calldata,
}: {
  value: ContractFunctionValue
  calldata: string
}): ReactElement | null => {
  const called = useMemo(() => getCalledFunction(value, calldata), [value, calldata])
  if (!called) return null

  const { fragment, args } = called
  const implementation = getNewImplementation(fragment, args)

  return (
    <>
      <FieldsGrid title="Function">
        <Typography variant="body2" sx={{ wordBreak: 'break-word' }}>
          {fragment.format()}
        </Typography>
      </FieldsGrid>

      {args.length > 0 && (
        <FieldsGrid title="Arguments">
          <Stack gap={1}>
            {fragment.inputs.map((param, i) => (
              <Typography variant="body2" sx={{ wordBreak: 'break-word' }} key={i} data-testid="argument">
                <Typography variant="caption" color="text.secondary" display="block" component="span">
                  {param.format('full')}
                </Typography>
                {args[i]}
              </Typography>
            ))}
          </Stack>
        </FieldsGrid>
      )}

      {implementation && <ImplementationCheck address={implementation} />}
    </>
  )
}

export default memo(ContractFunction)
