import { type ReactElement, useEffect, useMemo } from 'react'
import NextLink from 'next/link'
import { FormProvider, useForm } from 'react-hook-form'
import { Alert, Box, Button, CircularProgress, Container, Link, List, Paper, Typography } from '@mui/material'
import AddressBookInput from '@/components/common/AddressBookInput'
import SwarmBlock from '@/components/common/SwarmBlock'
import SafeListItem from '@/components/sidebar/SafeListItem'
import { AppRoutes } from '@/config/routes'
import { useCurrentChain } from '@/hooks/useChains'
import useWallet from '@/hooks/wallets/useWallet'
import { isSwarmChain } from '@/services/ethswarm'
import { useSwarmStatus } from '@/services/ethswarm/status'
import { useAppSelector } from '@/store'
import { selectAddedSafes } from '@/store/addedSafesSlice'
import { cleanInputValue, parsePrefixedAddress, sameAddress } from '@/utils/addresses'
import useOwnedSafes, { isDoubtful, type OwnedSafes, PAGE } from './useOwnedSafes'

const FIELD = 'owner'
/** Of the worker, where neither the app nor the catalog names a publisher of the index */
const NO_INDEX = 'NoDataset'

const SafeItems = ({ safes, checks }: { safes: string[]; checks: OwnedSafes['checks'] }): ReactElement => {
  const chain = useCurrentChain()

  return (
    <List>
      {safes.map((safe) => {
        const check = checks[safe]
        if (!chain || check?.result !== 'owner') return null
        return (
          <SafeListItem
            key={safe}
            address={safe}
            chainId={chain.chainId}
            threshold={check.threshold}
            owners={check.owners}
            href={{ pathname: AppRoutes.balances.index, query: { safe: `${chain.shortName}:${safe}` } }}
            shouldScrollToSafe={false}
            noActions
            hasFullAddress
          />
        )
      })}
    </List>
  )
}

const Results = ({
  found,
  known,
  isLoading,
  onMore,
  onRetry,
}: {
  found: OwnedSafes
  known: string[]
  isLoading: boolean
  onMore: () => void
  onRetry: () => void
}): ReactElement => {
  const { owner, index, safes, checks, asked, next } = found
  const shown = safes.slice(0, asked)
  const of = (result: string) => shown.filter((safe) => checks[safe]?.result === result)
  const owned = of('owner')
  const isKnown = (safe: string) => known.some((address) => sameAddress(address, safe))
  const added = owned.filter(isKnown)
  const others = owned.filter((safe) => !isKnown(safe))
  const failed = of('unknown')
  const reasons = [...new Set(failed.flatMap((safe) => (checks[safe].result === 'unknown' ? checks[safe].reason : [])))]
  const doubtful = shown.filter((safe) => isDoubtful(checks[safe], index))
  const former = of('notOwner').filter((safe) => !doubtful.includes(safe)).length
  const notKnown = of('notKnown').filter((safe) => !doubtful.includes(safe))
  const otherCode = of('otherCode')
  const isUnsure = [failed, doubtful, notKnown, otherCode].some(({ length }) => length > 0)
  const blocks = shown.flatMap((safe) => (checks[safe] && checks[safe].result !== 'unknown' ? checks[safe].block : []))
  const oldest = Math.min(...blocks)
  // The index ends at a final block
  const isMaybeNotFinal = blocks.some((block) => !index || block > index.block)
  const left = Math.max(0, safes.length - asked)

  return (
    <Box data-testid="owned-safes">
      <Typography mb={2} sx={{ wordBreak: 'break-all' }}>
        Safes of {owner}
      </Typography>

      {added.length > 0 && (
        <>
          <Typography variant="h5">Safes that you have added</Typography>
          <SafeItems safes={added} checks={checks} />
        </>
      )}

      {others.length > 0 && (
        <>
          <Typography variant="h5">Other Safes that name this address as an owner</Typography>
          <Alert severity="warning" sx={{ my: 2 }}>
            These need not be yours. Anyone can create a Safe that names any address as an owner, without asking. Do not
            send anything to a Safe only because it is in this list.
          </Alert>
          <SafeItems safes={others} checks={checks} />
        </>
      )}

      {isLoading && (
        <Box display="flex" alignItems="center" gap={1} my={2}>
          <CircularProgress size={20} /> Reading the owners of the Safes…
        </Box>
      )}

      {!isLoading && !owned.length && !isUnsure && !left && next === null && (
        <Typography my={2}>
          {index
            ? 'No Safe was found that has this address as an owner.'
            : 'None of the Safes that you have added has this address as an owner.'}
        </Typography>
      )}

      {failed.length > 0 && !isLoading && (
        <Alert severity="error" sx={{ my: 2, wordBreak: 'break-word' }}>
          The owners of {failed.length === 1 ? 'one Safe' : `${failed.length} Safes`} could not be read, so whether this
          address is one of them is not known: {failed.join(', ')}. Reason: {reasons.join('; ')}
          <Box>
            <Button size="small" onClick={onRetry} sx={{ px: 0 }}>
              Try again
            </Button>
          </Box>
        </Alert>
      )}

      {notKnown.length > 0 && (
        <Typography my={2} sx={{ wordBreak: 'break-word' }}>
          Not checked, as these are no Safes, or of a version that this app does not know: {notKnown.join(', ')}
        </Typography>
      )}

      {doubtful.length > 0 && !isLoading && (
        <Alert severity="warning" sx={{ my: 2, wordBreak: 'break-word' }}>
          The newest state that could be read is from before the end of the index. It does not show this address as an
          owner of these, but it may be one since: {doubtful.join(', ')}
          <Box>
            <Button size="small" onClick={onRetry} sx={{ px: 0 }}>
              Check again
            </Button>
          </Box>
        </Alert>
      )}

      {otherCode.length > 0 && (
        <Alert severity="warning" sx={{ my: 2, wordBreak: 'break-word' }}>
          These have the data of a Safe with this address as an owner, but not the code of a Safe that this app knows.
          They may be very old Safes, or something else that only looks like one: {otherCode.join(', ')}
        </Alert>
      )}

      {!isLoading && (left > 0 || next !== null) && (
        <Button variant="outlined" size="small" onClick={onMore}>
          {left > 0
            ? `Check ${Math.min(left, PAGE)} more of ${left}${next !== null ? ' or more' : ''} that are left`
            : 'Look for more'}
        </Button>
      )}

      <Typography variant="body2" color="text.secondary" mt={2}>
        {index ? (
          <>
            The index goes up to block <SwarmBlock block={index.block} time={index.timestamp} />. A Safe that is not in
            this list can still have this address as an owner: the index may lack it, or it is newer than the index.
            Safes that this address controls only through another Safe or contract are not looked for.
          </>
        ) : (
          `Only Safes that you have added are checked, as there was no index to look for others in.${
            found.indexError?.name === NO_INDEX ? '' : ' Press Find to try that again.'
          }`
        )}
        {blocks.length > 0 && (
          <>
            {' '}
            The contracts were read at block <SwarmBlock block={oldest} /> or newer.
            {index && oldest < index.block && ' That is before the end of the index, so they may have changed since.'}
          </>
        )}
        {former > 0 &&
          ` ${
            former === 1 ? 'One Safe is' : `${former} Safes are`
          } not shown, as this address was not an owner there then.`}
        {isMaybeNotFinal &&
          ' The newest blocks are not final: a reorganisation of the chain could still take away what was read there. Press Find to read it again.'}
      </Typography>
    </Box>
  )
}

/** `what` could not be read, or without it nothing was found at all */
const SearchError = ({ error, what }: { error: Error; what?: string }): ReactElement => {
  const isMissing = error.name === NO_INDEX
  return (
    <Alert severity={isMissing ? 'info' : 'error'} sx={{ my: 2 }}>
      {isMissing
        ? 'This copy of the app knows of no index of owners on Swarm. You can still load a Safe by its own address.'
        : what
        ? `${what} could not be read, so there may be more Safes: ${error.message}`
        : `The search failed, so this says nothing about which Safes there are: ${error.message}`}
    </Alert>
  )
}

/** Safes by an owner's address, on the network that is read from Swarm. Nothing is added or opened by itself */
const FindSafes = (): ReactElement => {
  const chain = useCurrentChain()
  const wallet = useWallet()
  const addedSafes = useAppSelector((state) => selectAddedSafes(state, chain?.chainId ?? ''))
  const added = useMemo(
    () =>
      Object.entries(addedSafes ?? {}).map(([address, { owners }]) => ({
        address,
        owners: owners.map(({ value }) => value),
      })),
    [addedSafes],
  )
  const known = useMemo(() => added.map(({ address }) => address), [added])
  const status = useSwarmStatus()
  const { isReady, isInterrupted, found, error, isLoading, find, more, retry, reset } = useOwnedSafes(added)
  const formMethods = useForm<{ [FIELD]: string }>({ mode: 'onChange', defaultValues: { [FIELD]: '' } })
  const { handleSubmit, setValue, formState, watch } = formMethods

  // `formState.isValid` stays false for an address that was entered before the connection was up. Submitting checks it
  // What was found is of the address that was in the field
  const value = watch(FIELD)
  useEffect(() => reset(), [value, reset])

  const onSubmit = handleSubmit((data) => {
    find(parsePrefixedAddress(cleanInputValue(data[FIELD])).address)
  })

  return (
    <Container maxWidth="md" sx={{ mt: [2, null, 7] }}>
      <Typography variant="h2" pb={2}>
        Find Safes by owner
      </Typography>

      <Paper sx={{ p: [2, 3] }}>
        {!isSwarmChain(chain?.chainId) ? (
          <Typography>This works on Ethereum mainnet only, where the app reads from Swarm.</Typography>
        ) : (
          <>
            <FormProvider {...formMethods}>
              <form onSubmit={onSubmit}>
                <AddressBookInput name={FIELD} label="Address of an owner" />
                <Box display="flex" flexWrap="wrap" gap={2} my={2}>
                  <Button
                    type="submit"
                    variant="contained"
                    disabled={!isReady || !value || !!formState.errors[FIELD] || isLoading}
                  >
                    Find
                  </Button>
                  {wallet && (
                    <Button onClick={() => setValue(FIELD, wallet.address, { shouldValidate: true })}>
                      Use the connected wallet&apos;s address
                    </Button>
                  )}
                </Box>
              </form>
            </FormProvider>

            {!isReady && status?.state !== 'error' && (
              <Typography color="text.secondary">Connecting to Swarm…</Typography>
            )}

            {isInterrupted && (
              <Alert severity="info" sx={{ my: 2 }}>
                The connection to Swarm was replaced or lost, and what was found with it is gone.{' '}
                {isReady ? 'Please search again.' : 'You can search again once it is back.'}
              </Alert>
            )}

            {found?.indexError && <SearchError error={found.indexError} what="The index of owners" />}
            {error && <SearchError error={error} what={found && 'The rest of the index'} />}

            {found && <Results found={found} known={known} isLoading={isLoading} onMore={more} onRetry={retry} />}

            {isLoading && !found && (
              <Box display="flex" alignItems="center" gap={1}>
                <CircularProgress size={20} /> Searching…
              </Box>
            )}
          </>
        )}

        <Box mt={3}>
          <Link component={NextLink} href={{ pathname: AppRoutes.newSafe.load, query: { chain: chain?.shortName } }}>
            Load a Safe by its address
          </Link>
        </Box>
      </Paper>
    </Container>
  )
}

export default FindSafes
