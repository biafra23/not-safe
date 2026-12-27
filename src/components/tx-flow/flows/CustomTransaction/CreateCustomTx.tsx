import { type ReactElement, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { useForm } from 'react-hook-form'
import { Button, CardActions, Divider, FormControl, InputAdornment, TextField, Typography } from '@mui/material'
import TxCard from '@/components/tx-flow/common/TxCard'
import commonCss from '@/components/tx-flow/common/styles.module.css'
import { isValidAddress, validateAddress, validateHexData } from '@/utils/validation'
import useBalances from '@/hooks/useBalances'
import { safeFormatUnits } from '@/utils/formatters'
import { parseUnits } from 'ethers/lib/utils'
import { useCurrentChain } from '@/hooks/useChains'
import { SafeTxContext } from '@/components/tx-flow/SafeTxProvider'
import type { UpgradeCall } from '@/utils/proxy'
import { isPayableKnown } from '@/utils/contract-call'
import ContractFunction, { buildCall, EMPTY_FUNCTION, type ContractFunctionValue } from './ContractFunction'
import ProxyUpgrade from './ProxyUpgrade'
import type { CustomTransactionParams } from '.'

const CreateCustomTx = ({
  params,
  onSubmit,
  txNonce,
}: {
  params: CustomTransactionParams
  onSubmit: (data: CustomTransactionParams) => void
  txNonce?: number
}): ReactElement => {
  const { setNonce } = useContext(SafeTxContext)
  const chain = useCurrentChain()
  const { balances } = useBalances()
  const nativeToken = balances.find((item) => item.tokenInfo.type === 'NATIVE_TOKEN')
  const nativeSymbol = chain?.nativeCurrency.symbol || 'ETH'
  const nativeDecimals = nativeToken?.tokenInfo.decimals ?? chain?.nativeCurrency.decimals ?? 18

  const {
    register,
    handleSubmit,
    setValue,
    watch,
    formState: { errors, isValid },
  } = useForm<CustomTransactionParams>({
    defaultValues: {
      contractAddress: params.contractAddress,
      value: params.value || '0',
      calldata: params.calldata || '0x',
    },
    mode: 'onChange',
    delayError: 500,
  })

  const [call, setCall] = useState<ContractFunctionValue>({
    functionAbi: params.functionAbi ?? '',
    functionSignature: params.functionSignature ?? '',
    functionArgs: params.functionArgs ?? [],
    functionOfArgs: params.functionOfArgs,
  })
  const { fragment, calldata } = useMemo(() => buildCall(call), [call])
  const hasFunction = !!call.functionAbi.trim()
  const address = (watch('contractAddress') ?? '').trim()
  const isUnpayable = !!fragment && !fragment.payable && Number(watch('value')) > 0
  const isValueRefused = isUnpayable && isPayableKnown(call.functionAbi)

  const onCallChange = useCallback(
    (next: ContractFunctionValue) => {
      setCall(next)
      // Calldata that was typed is of no function
      if (!hasFunction && !next.functionAbi.trim()) return
      // Never what an earlier version of the call made: until it is complete there is none
      setValue('calldata', buildCall(next).calldata ?? '0x', { shouldValidate: true })
    },
    [hasFunction, setValue],
  )

  const onUpgrade = useCallback(
    ({ to, functions, args }: UpgradeCall) => {
      setValue('contractAddress', to, { shouldValidate: true })
      onCallChange({
        functionAbi: functions.join('\n'),
        functionSignature: '',
        functionArgs: args,
        functionOfArgs: functions[0],
      })
    },
    [onCallChange, setValue],
  )

  const validateValue = (value: string) => {
    if (!value || value === '0') return

    try {
      const valueBN = parseUnits(value, nativeDecimals)

      if (nativeToken && valueBN.gt(nativeToken.balance)) {
        return 'Insufficient balance'
      }
    } catch (_error) {
      return 'Invalid amount'
    }
  }

  useEffect(() => {
    if (txNonce !== undefined) {
      setNonce(txNonce)
    }
  }, [setNonce, txNonce])

  return (
    <TxCard>
      <form
        onSubmit={handleSubmit((data) =>
          onSubmit({
            ...data,
            // Also when there is none, so that one of before is gone
            ...(hasFunction ? call : EMPTY_FUNCTION),
            value: data.value.trim() || '0',
            calldata: data.calldata.trim() || '0x',
          }),
        )}
        className={commonCss.form}
      >
        <Typography variant="body2">
          Interact with any contract by providing the target address, and either calldata or a function.
        </Typography>

        <FormControl fullWidth sx={{ mt: 2 }}>
          <TextField
            {...register('contractAddress', {
              required: 'Contract address is required',
              validate: (value) => validateAddress(value),
            })}
            label="Contract address"
            error={!!errors.contractAddress}
            helperText={errors.contractAddress?.message}
            InputLabelProps={{ shrink: address ? true : undefined }}
            autoFocus
          />
        </FormControl>

        {isValidAddress(address) && <ProxyUpgrade address={address} onUpgrade={onUpgrade} />}

        <FormControl fullWidth sx={{ mt: 2 }}>
          <TextField
            {...register('value', { validate: validateValue })}
            label="Value"
            error={!!errors.value || isValueRefused}
            helperText={
              errors.value?.message ||
              (isValueRefused && 'This function takes no value: the transaction would fail') ||
              (isUnpayable && 'Fails unless this function is payable. If it is, add that word after it') ||
              (nativeToken
                ? `Balance: ${safeFormatUnits(nativeToken.balance, nativeToken.tokenInfo.decimals)} ${
                    nativeToken.tokenInfo.symbol
                  }`
                : undefined)
            }
            InputProps={{
              endAdornment: <InputAdornment position="end">{nativeSymbol}</InputAdornment>,
            }}
          />
        </FormControl>

        <ContractFunction value={call} onChange={onCallChange} />

        <FormControl fullWidth sx={{ mt: 2 }}>
          <TextField
            {...register('calldata', {
              validate: (value) => validateHexData(value),
            })}
            label="Calldata"
            error={!!errors.calldata}
            helperText={errors.calldata?.message ?? (hasFunction ? 'Made from the function above' : undefined)}
            inputProps={{ readOnly: hasFunction }}
            InputLabelProps={{ shrink: hasFunction || watch('calldata') ? true : undefined }}
            multiline
            rows={4}
          />
        </FormControl>

        <Divider className={commonCss.nestedDivider} />

        <CardActions>
          <Button variant="contained" type="submit" disabled={!isValid || (hasFunction && !calldata) || isValueRefused}>
            Next
          </Button>
        </CardActions>
      </form>
    </TxCard>
  )
}

export default CreateCustomTx
