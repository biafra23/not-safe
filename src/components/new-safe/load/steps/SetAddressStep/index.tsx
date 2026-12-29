import type { StepRenderProps } from '@/components/new-safe/CardStepper/useCardStepper'
import type { LoadSafeFormData } from '@/components/new-safe/load'
import { FormProvider, useForm } from 'react-hook-form'
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Divider,
  Grid,
  InputAdornment,
  SvgIcon,
  Tooltip,
  Typography,
} from '@mui/material'
import layoutCss from '@/components/new-safe/create/styles.module.css'
import NameInput from '@/components/common/NameInput'
import InfoIcon from '@/public/images/notifications/info.svg'
import css from '@/components/new-safe/create/steps/SetNameStep/styles.module.css'
import NetworkSelector from '@/components/common/NetworkSelector'
import { useMnemonicSafeName } from '@/hooks/useMnemonicName'
import { useAddressResolver } from '@/hooks/useAddressResolver'
import ArrowBackIcon from '@mui/icons-material/ArrowBack'
import AddressInput from '@/components/common/AddressInput'
import React, { useEffect, type FormEvent } from 'react'
import useChainId from '@/hooks/useChainId'
import { useCurrentChain } from '@/hooks/useChains'
import { useAppSelector } from '@/store'
import { selectAddedSafes } from '@/store/addedSafesSlice'
import { AppRoutes } from '@/config/routes'
import MUILink from '@mui/material/Link'
import Link from 'next/link'
import { useRouter } from 'next/router'
import { getSafeSDKAndImplementation } from '@/hooks/coreSDK/useInitSafeCoreSDK'
import { useWeb3ReadOnly } from '@/hooks/wallets/web3'
import { isSwarmChain } from '@/services/ethswarm'
import { asError } from '@/services/exceptions/utils'
import { parsePrefixedAddress } from '@/utils/addresses'

enum Field {
  name = 'name',
  address = 'address',
}

type FormData = {
  [Field.name]: string
  [Field.address]: string
}

const SetAddressStep = ({ data, onSubmit, onBack }: StepRenderProps<LoadSafeFormData>) => {
  const router = useRouter()
  const currentChainId = useChainId()
  const currentChain = useCurrentChain()
  const addedSafes = useAppSelector((state) => selectAddedSafes(state, currentChainId))
  const formMethods = useForm<FormData>({
    mode: 'all',
    defaultValues: {
      [Field.name]: data.name,
      [Field.address]: data.address,
    },
  })

  const {
    handleSubmit,
    formState: { errors, isValid },
    watch,
    getValues,
    trigger,
    setValue,
  } = formMethods

  // Entered with the prefix of another network than the one chosen then, it still has that prefix
  const { prefix, address: enteredAddress } = parsePrefixedAddress(watch(Field.address))

  const randomName = useMnemonicSafeName()
  const { ens, name, resolving } = useAddressResolver(enteredAddress)

  const web3ReadOnly = useWeb3ReadOnly()

  // Address book, ENS, mnemonic
  const fallbackName = name || ens || randomName

  // The field gives a checksummed address, as the keys are. Until its name is resolved it is not in there
  const isAdded = (address: string) => !!currentChain && Object.keys(addedSafes ?? {}).includes(address)
  const isPrefixMatching = !!prefix && prefix === currentChain?.shortName
  const isAddedSafe = (!prefix || isPrefixMatching) && isAdded(enteredAddress)

  // It may be added only on the network that was just chosen: then the last error no longer holds
  useEffect(() => {
    if (isAddedSafe) trigger(Field.address)
  }, [isAddedSafe, trigger])

  // Its network was chosen now: from here on it is an address like any other
  useEffect(() => {
    if (isPrefixMatching) setValue(Field.address, enteredAddress, { shouldValidate: true })
  }, [isPrefixMatching, enteredAddress, setValue])

  const validateSafeAddress = async (address: string) => {
    // It is known to be one, and is opened instead
    if (isAdded(address)) return

    if (!web3ReadOnly) {
      return isSwarmChain(currentChainId)
        ? 'Not connected to Swarm yet, please try again in a moment.'
        : 'Web3 not available, please check your RPC URL.'
    }

    try {
      await getSafeSDKAndImplementation(
        web3ReadOnly,
        address,
        currentChainId,
        currentChain?.multisendAddress,
        currentChain?.multisendCallOnlyAddress,
      )
    } catch (_error: any) {
      // Without the reason, a read that failed would look like a wrong address
      if (isSwarmChain(currentChainId)) {
        return `This address could not be loaded as a Safe Account: ${asError(_error).message}`
      }
      return 'Address given is not a valid Safe Account address on the current network.'
    }
  }

  const goToNextStep = handleSubmit((data: FormData) => {
    onSubmit({
      [Field.name]: data[Field.name] || fallbackName,
      [Field.address]: parsePrefixedAddress(data[Field.address]).address,
    })
  })

  const onFormSubmit = (event: FormEvent) => {
    if (!isAddedSafe) return goToNextStep(event)

    event.preventDefault()
    router.push({
      pathname: AppRoutes.balances.index,
      query: { safe: `${currentChain?.shortName}:${enteredAddress}` },
    })
  }

  const handleBack = () => {
    const formData = getValues()
    onBack({
      ...formData,
      [Field.name]: formData.name || fallbackName,
    })
  }

  return (
    <FormProvider {...formMethods}>
      <form onSubmit={onFormSubmit}>
        <Box className={layoutCss.row}>
          <Grid container spacing={[3, 1]} mb={3} pr="40px">
            <Grid item xs={12} md>
              <NameInput
                name={Field.name}
                label={errors?.[Field.name]?.message || 'Name'}
                placeholder={fallbackName}
                // It would not be saved
                disabled={isAddedSafe}
                InputLabelProps={{ shrink: true }}
                InputProps={{
                  endAdornment: resolving ? (
                    <InputAdornment position="end">
                      <CircularProgress size={20} />
                    </InputAdornment>
                  ) : (
                    <Tooltip
                      title="This name is stored locally and will never be shared with us or any third parties."
                      arrow
                      placement="top"
                    >
                      <InputAdornment position="end">
                        <SvgIcon component={InfoIcon} inheritViewBox />
                      </InputAdornment>
                    </Tooltip>
                  ),
                }}
              />
            </Grid>
            <Grid item order={[-1, 1]}>
              <Box className={css.select}>
                <NetworkSelector />
              </Box>
            </Grid>
          </Grid>

          <AddressInput label="Safe Account" validate={validateSafeAddress} name={Field.address} />

          {isAddedSafe && (
            <Alert severity="info" sx={{ mt: 2 }}>
              You’ve already added this Safe.
            </Alert>
          )}

          <Typography mt={4}>
            By continuing, you agree to have read and understood the{' '}
            <Link href={AppRoutes.imprint} passHref legacyBehavior>
              <MUILink>legal imprint</MUILink>
            </Link>
            .
          </Typography>
        </Box>

        <Divider />

        <Box className={layoutCss.row}>
          <Box display="flex" flexDirection="row" justifyContent="space-between" gap={3}>
            <Button variant="outlined" size="small" onClick={handleBack} startIcon={<ArrowBackIcon fontSize="small" />}>
              Back
            </Button>
            <Button
              data-testid="load-safe-next-btn"
              type="submit"
              variant="contained"
              size="stretched"
              disabled={!isAddedSafe && !isValid}
            >
              {isAddedSafe ? 'Open Safe' : 'Next'}
            </Button>
          </Box>
        </Box>
      </form>
    </FormProvider>
  )
}

export default SetAddressStep
