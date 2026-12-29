import type { ReactElement } from 'react'
import { useEffect, useCallback, useRef, useMemo, useState } from 'react'
import {
  Button,
  InputAdornment,
  TextField,
  type TextFieldProps,
  CircularProgress,
  IconButton,
  SvgIcon,
  Skeleton,
} from '@mui/material'
import { useFormContext, useWatch, type Validate, get } from 'react-hook-form'
import { validatePrefixedAddress } from '@/utils/validation'
import { useCurrentChain } from '@/hooks/useChains'
import useNameResolver from './useNameResolver'
import ScanQRButton from '../ScanQRModal/ScanQRButton'
import { FEATURES, hasFeature } from '@/utils/chains'
import { cleanInputValue, parsePrefixedAddress, sameAddress } from '@/utils/addresses'
import useDebounce from '@/hooks/useDebounce'
import CaretDownIcon from '@/public/images/common/caret-down.svg'
import SaveAddressIcon from '@/public/images/common/save-address.svg'
import classnames from 'classnames'
import css from './styles.module.css'
import inputCss from '@/styles/inputs.module.css'
import Identicon from '../Identicon'
import SwarmBlock from '../SwarmBlock'

export type AddressInputProps = TextFieldProps & {
  name: string
  address?: string
  onOpenListClick?: () => void
  isAutocompleteOpen?: boolean
  validate?: Validate<string>
  deps?: string | string[]
  onAddressBookClick?: () => void
}

const AddressInput = ({
  name,
  validate,
  required = true,
  onOpenListClick,
  isAutocompleteOpen,
  onAddressBookClick,
  deps,
  ...props
}: AddressInputProps): ReactElement => {
  const {
    register,
    setValue,
    control,
    formState: { errors, isValidating },
    trigger,
  } = useFormContext()

  const currentChain = useCurrentChain()
  const rawValueRef = useRef<string>('')
  /** The last value that the validation is through with */
  const [checkedAddress, setCheckedAddress] = useState('')
  const watchedValue = useWatch({ name, control })
  const currentShortName = currentChain?.shortName || ''

  // Fetch an ENS resolution for the current address
  const isDomainLookupEnabled = !!currentChain && hasFeature(currentChain, FEATURES.DOMAIN_LOOKUP)
  const {
    name: domain,
    isResolving: resolving,
    error: resolverError,
    reason,
    address,
    resolved,
    retry,
  } = useNameResolver(isDomainLookupEnabled ? watchedValue : '', currentShortName)

  // errors[name] doesn't work with nested field names like 'safe.address', need to use the lodash get
  const fieldError = resolverError || get(errors, name)

  // The name is gone from the field by then, and the address is what counts
  const shownAddress = watchedValue ? parsePrefixedAddress(watchedValue).address : ''
  const isOfName = !!resolved && sameAddress(resolved.address, shownAddress)

  const isChecked = sameAddress(checkedAddress, shownAddress)

  // Debounce the field error unless there's no error or it's resolving a domain
  let error = useDebounce(fieldError, 500)
  // An address is not typed letter by letter when it comes from a name
  if (resolverError || isOfName) error = fieldError
  // Until it is checked, the error is still that of the name
  if (!fieldError || resolving || address || (isOfName && !isChecked)) error = undefined

  // Validation function based on the current chain prefix
  const validatePrefixed = useMemo(() => validatePrefixedAddress(currentShortName), [currentShortName])

  // Update the input value
  const setAddressValue = useCallback(
    (value: string) => setValue(name, value, { shouldValidate: true }),
    [setValue, name],
  )

  // On ENS resolution, update the input value
  useEffect(() => {
    if (address) {
      setAddressValue(`${currentShortName}:${address}`)
    }
  }, [address, currentShortName, setAddressValue])

  const nameText = resolving ? (
    `Looking up the address of ${domain}…`
  ) : resolverError ? (
    <>
      {/* The label has only one line */}
      {reason && <>The reason: {reason.replace(/\.$/, '')}. </>}
      <Button size="small" onClick={retry} sx={{ px: 0 }}>
        Try again
      </Button>
    </>
  ) : isOfName ? (
    <>
      {resolved.name} is {resolved.address}
      {resolved.block !== undefined && (
        <>
          {' '}
          as of block <SwarmBlock block={resolved.block} time={resolved.timestamp} />
        </>
      )}
    </>
  ) : undefined

  const endAdornment = (
    <InputAdornment position="end">
      {resolving || isValidating ? (
        <CircularProgress size={20} />
      ) : !props.disabled ? (
        <>
          {onAddressBookClick && (
            <IconButton onClick={onAddressBookClick}>
              <SvgIcon component={SaveAddressIcon} inheritViewBox fontSize="small" color="primary" />
            </IconButton>
          )}

          <ScanQRButton onScan={setAddressValue} />

          {onOpenListClick && (
            <IconButton
              onClick={onOpenListClick}
              className={classnames(css.openButton, { [css.rotated]: isAutocompleteOpen })}
              color="primary"
            >
              <SvgIcon component={CaretDownIcon} inheritViewBox fontSize="small" />
            </IconButton>
          )}
        </>
      ) : null}
    </InputAdornment>
  )

  return (
    <>
      <TextField
        {...props}
        className={inputCss.input}
        autoComplete="off"
        autoFocus={props.focused}
        label={<>{error?.message || props.label}</>}
        error={!!error}
        fullWidth
        spellCheck={false}
        helperText={nameText ?? props.helperText}
        FormHelperTextProps={{ component: 'div', className: css.helperText } as TextFieldProps['FormHelperTextProps']}
        InputProps={{
          ...(props.InputProps || {}),

          // Display the current short name in the adornment, unless the value contains the same prefix
          startAdornment: (
            <InputAdornment position="end" sx={{ ml: 0, gap: 1 }}>
              {watchedValue && !fieldError ? (
                <Identicon address={parsePrefixedAddress(watchedValue).address} size={32} />
              ) : (
                <Skeleton variant="circular" width={32} height={32} animation={false} />
              )}

              {!rawValueRef.current.startsWith(`${currentShortName}:`) && <>{currentShortName}:</>}
            </InputAdornment>
          ),

          endAdornment,
        }}
        InputLabelProps={{
          ...(props.InputLabelProps || {}),
          shrink: true,
        }}
        {...register(name, {
          deps,

          required,

          setValueAs: (value: string): string => {
            // Clean the input value
            const cleanValue = cleanInputValue(value)
            rawValueRef.current = cleanValue
            // This also checksums the address
            if (validatePrefixed(cleanValue) === undefined) {
              // if the prefix is correct we remove it from the value
              return parsePrefixedAddress(cleanValue).address
            } else {
              // we keep invalid prefixes such that the validation error is persistet
              return cleanValue
            }
          },

          validate: async () => {
            const value = rawValueRef.current
            if (value) {
              const { address } = parsePrefixedAddress(value)
              const result = validatePrefixed(value) || (await validate?.(address))
              // One that is slower than the next is of no use any more
              if (address === parsePrefixedAddress(rawValueRef.current).address) setCheckedAddress(address)
              return result
            }
          },

          // Workaround for a bug in react-hook-form that it restores a cached error state on blur
          onBlur: () => setTimeout(() => trigger(name), 100),
        })}
        // Workaround for a bug in react-hook-form when `register().value` is cached after `setValueAs`
        // Only seems to occur on the `/load` route
        value={watchedValue}
      />
    </>
  )
}

export default AddressInput
