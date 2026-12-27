import { type ReactElement, useEffect, useState } from 'react'
import {
  Alert,
  Button,
  Collapse,
  LinearProgress,
  Table,
  TableBody,
  TableCell,
  TableRow,
  Typography,
} from '@mui/material'
import { getAddress } from 'ethers/lib/utils'
import TokenAmount from '@/components/common/TokenAmount'
import TokenExplorerLink from '@/components/common/TokenExplorerLink'
import useAsync from '@/hooks/useAsync'
import useBalances from '@/hooks/useBalances'
import useChainId from '@/hooks/useChainId'
import { useTokenFinder, useTokenFinderState } from '@/hooks/useTokenFinder'
import { useWeb3ReadOnly } from '@/hooks/wallets/web3'
import { formatBlock, formatDay, formatEstimatedTime, formatTime } from '@/services/ethswarm/format'
import { KNOWN_TOKENS } from '@/services/ethswarm/knownTokens'
import { SwarmProvider } from '@/services/ethswarm/provider'
import { useFreedomSource, useSwarmStatus } from '@/services/ethswarm/status'
import {
  type FoundNft,
  type FoundToken,
  getAmount,
  isTrusted,
  MAX_TRUSTED_IDS,
  ROUND,
} from '@/services/ethswarm/tokenFinder'
import { useAppDispatch, useAppSelector } from '@/store'
import { add as addCollectible, selectCustomCollectiblesByChain } from '@/store/customCollectiblesSlice'
import { add as addToken, selectCustomTokensByChain } from '@/store/customTokensSlice'
import { shortenAddress } from '@/utils/formatters'

type Row = {
  address: string
  symbol: string
  name: string
  isLookalike: boolean
  amount: ReactElement
  add: () => void
}

const HiddenRow = ({ row }: { row: Row }): ReactElement => (
  <TableRow>
    <TableCell>
      <Typography>{row.name || row.symbol || 'No name'}</Typography>
      <Typography variant="body2" color="text.secondary" component="div">
        {shortenAddress(row.address)} <TokenExplorerLink address={row.address} />
      </Typography>
      {row.isLookalike && (
        <Typography variant="body2" color="error">
          Not the well-known token: this is another contract that uses its symbol or name.
        </Typography>
      )}
    </TableCell>
    <TableCell>{row.amount}</TableCell>
    <TableCell align="right">
      <Button size="small" onClick={row.add}>
        Show as asset
      </Button>
    </TableCell>
  </TableRow>
)

/** One row for a collection, however many ids it sent */
const useHiddenNfts = (nfts: FoundNft[], cutCollections: string[]): Row[] => {
  const dispatch = useAppDispatch()
  const chainId = useChainId()
  const added = useAppSelector((state) => selectCustomCollectiblesByChain(state, chainId))
  const byCollection = new Map<string, FoundNft[]>()
  nfts
    .filter((nft) => getAmount(nft) > 0 && !isTrusted(nft))
    .filter(({ address }) => !added.some((item) => item.address.toLowerCase() === address))
    .forEach((nft) => byCollection.set(nft.address, (byCollection.get(nft.address) ?? []).concat(nft)))

  return Array.from(byCollection.values()).map((items) => {
    const { symbol, name, trust } = items[0]
    const address = getAddress(items[0].address)
    const count = cutCollections.includes(items[0].address) ? `${items.length} or more` : items.length
    return {
      address,
      symbol,
      name,
      isLookalike: trust === 'lookalike',
      amount: <Typography>{count === 1 ? '1 NFT' : `${count} NFTs`}</Typography>,
      add: () => dispatch(addCollectible([chainId, { address, name, symbol }])),
    }
  })
}

const useHiddenTokens = (tokens: FoundToken[]): Row[] => {
  const dispatch = useAppDispatch()
  const chainId = useChainId()
  const added = useAppSelector((state) => selectCustomTokensByChain(state, chainId))
  // Also those of the chosen token list
  const { balances } = useBalances()
  const shown = new Set(balances.map(({ tokenInfo }) => tokenInfo.address.toLowerCase()))

  return tokens
    .filter((token) => getAmount(token) > 0 && !isTrusted(token) && !shown.has(token.address))
    .filter(({ address }) => !added.some((item) => item.address.toLowerCase() === address))
    .map((token) => {
      const { symbol, name, decimals, trust } = token
      const address = getAddress(token.address)
      return {
        address,
        symbol,
        name,
        isLookalike: trust === 'lookalike',
        amount: <TokenAmount value={getAmount(token).toString()} decimals={decimals} tokenSymbol={symbol} />,
        add: () =>
          dispatch(addToken([chainId, { chainId: Number(chainId), address, name: name || symbol, symbol, decimals }])),
      }
    })
}

/** Contracts named in the text. Anyone can send tokens of more */
const MAX_UNLISTED = 5

/** How far the search for tokens got, and what it found that may be spam. It starts the search */
const SwarmFoundTokens = ({ variant = 'token' }: { variant?: 'token' | 'nft' }): ReactElement | null => {
  const chainId = useChainId()
  const finder = useTokenFinder()
  const state = useTokenFinderState()
  const provider: unknown = useWeb3ReadOnly()
  const status = useSwarmStatus()
  const freedom = useFreedomSource()
  const [isOpen, setIsOpen] = useState(false)
  const hiddenTokens = useHiddenTokens(state?.tokens ?? [])
  const hiddenNfts = useHiddenNfts(state?.nfts ?? [], state?.cutCollections ?? [])

  // Freedom Browser lets a site that is not connected read so little that this would hold up all the rest
  const isLimited = !!freedom && !freedom.connected
  useEffect(() => {
    if (!isLimited) finder?.start()
  }, [finder, isLimited])

  const addedCollections = useAppSelector((state) => selectCustomCollectiblesByChain(state, chainId))
  useEffect(() => {
    finder?.setAdded(addedCollections.map(({ address }) => address))
  }, [finder, addedCollections])

  const base = status?.state === 'ready' ? status.assetsBase ?? status.base : undefined
  // Of the index, which can go further back than the blocks
  const firstBlock = state?.firstBlock
  const [firstTime, , isTimeLoading] = useAsync(async () => {
    // Without it the text has an estimate, which is no failed read to report. From block 0 on it is all there is
    if (provider instanceof SwarmProvider && firstBlock) return provider.blockTime(firstBlock)
  }, [provider, firstBlock])

  if (!finder || !state || !base) return null

  const { isLoading, error, checked, total, isIndexRead, missing, failed, failure, isChangeWhole, unread, unlisted } =
    state
  const isNft = variant === 'nft'
  const hidden = isNft ? hiddenNfts : hiddenTokens
  const what = isNft ? 'NFTs' : 'tokens'
  const unlistedHere = unlisted.filter((contract) => contract.isNft === isNft)
  const hasStarted = isLoading || checked > 0 || isIndexRead
  const left = total - checked
  const isOnlyFailed = isIndexRead && failed > 0 && left === failed
  const hasMore = !hasStarted || left > 0 || !isIndexRead
  // The table of hidden ones says it for those
  const cut = isNft
    ? state.cutCollections.filter((address) => !hidden.some((row) => row.address.toLowerCase() === address))
    : []
  const getSince = () => {
    if (!firstBlock) return ''
    if (firstTime !== undefined) return ` since ${formatDay(firstTime)}`
    return ` since block ${formatBlock(firstBlock)}${isTimeLoading ? '' : ` (${formatEstimatedTime(firstBlock)})`}`
  }
  const since = getSince()

  return (
    <>
      <Alert severity={error ? 'warning' : 'info'} sx={{ mt: 2 }} data-testid="swarm-found-tokens">
        {isLoading && total === 0 ? (
          `Looking for ${what} in the transactions that name this Safe. `
        ) : isIndexRead && total + missing === 0 ? (
          `No transaction${since} has an event that names this Safe, as a transfer of ${what} would. `
        ) : isIndexRead && total === 0 ? (
          `None of the ${missing.toLocaleString(
            'en-US',
          )} transactions${since} with an event that names this Safe is on this Swarm node. `
        ) : hasStarted ? (
          <>
            Looked for {what} in {checked.toLocaleString('en-US')} of {!isIndexRead && 'at least '}
            {total.toLocaleString('en-US')} transactions{since} with an event that names this Safe.{' '}
            {missing > 0 && `${missing.toLocaleString('en-US')} more are not on this Swarm node. `}
          </>
        ) : (
          `This Safe’s ${what} can be looked for in its transactions. `
        )}
        {isNft
          ? 'NFTs it received earlier are only found if you add their collection, and if that lists them.'
          : `Tokens it received earlier are only found if they are among ${KNOWN_TOKENS.length} well-known ones${
              base.snapshot ? ` and it had them on ${formatDay(base.snapshot.timestamp)}` : ''
            }. Add others by hand.`}
        {!isNft && hasStarted && !isLoading && !isChangeWhole && (
          <> Changes after {formatTime(base.timestamp)} are not complete.</>
        )}
        {hasStarted && !isLoading && base.block > base.lastBlock && (
          <>
            {' '}
            {isNft ? 'NFTs' : 'A token'} it got for the first time after {formatTime(base.lastTimestamp)}{' '}
            {isNft ? 'are' : 'is'} found once that block is final and in the index, mostly within the hour.
          </>
        )}
        {!isNft && !isLoading && state.unasked > 0 && (
          <div>
            {base.snapshot &&
              (state.isSinceCut
                ? `Not all transactions since ${formatDay(base.snapshot.timestamp)} were looked at. `
                : `Which transactions there were since ${formatDay(
                    base.snapshot.timestamp,
                  )} is known only from an index. `)}
            {state.isSinceCut
              ? 'The Safe may have got tokens in the others that are not shown here.'
              : 'If it leaves one out, a token that came with it is not shown here.'}{' '}
            <Button size="small" onClick={finder.askAll}>
              Check all {KNOWN_TOKENS.length} well-known tokens
            </Button>
          </div>
        )}
        {isNft && ` At most ${MAX_TRUSTED_IDS} NFTs of a collection are listed.`}
        {isNft && hasStarted && !isLoading && !isChangeWhole && (
          <> NFTs that were sent on after {formatTime(base.timestamp)} may still be listed.</>
        )}
        {cut.length > 0 && (
          <div>
            Not all NFTs were looked at of {cut.map((address) => shortenAddress(getAddress(address))).join(', ')}.
          </div>
        )}
        {failed > 0 && (
          <div>
            {failed === 1 ? 'One transaction' : `${failed.toLocaleString('en-US')} transactions`} could not be read
            {failure && `: ${failure}`}.
          </div>
        )}
        {unread.length > 0 && (
          <div>
            {unread.length === 1 ? 'One contract' : `${unread.length} contracts`} could not be read, so what this Safe
            has there may be missing.
          </div>
        )}
        {unlistedHere.length > 0 && (
          <div>
            Not listed, as {unlistedHere.length === 1 ? 'it gives' : 'they give'} no usable answer at the block of these
            balances:{' '}
            {unlistedHere
              .slice(0, MAX_UNLISTED)
              .map(({ address }) => shortenAddress(getAddress(address)))
              .join(', ')}
            {unlistedHere.length > MAX_UNLISTED && ` and ${unlistedHere.length - MAX_UNLISTED} more`}. This Safe may
            have something there, if the token is newer than that block or could not be read. It can also be spam.
          </div>
        )}
        {error && <div>The search stopped: {error.message}</div>}
        {isLoading && <LinearProgress sx={{ my: 1 }} />}
        {!isLoading && (error || hasMore || unread.length > 0) && (
          <div>
            <Button size="small" sx={{ ml: -1 }} onClick={finder.findMore}>
              {error || isOnlyFailed || (!hasMore && unread.length > 0)
                ? 'Try again'
                : !hasStarted
                ? `Look for ${what}`
                : `Look at ${Math.min(ROUND, left) || ROUND} more`}
            </Button>
          </div>
        )}
      </Alert>

      {hidden.length > 0 && (
        <Alert severity="warning" sx={{ mt: 2 }} data-testid="swarm-hidden-tokens">
          {hidden.length} {isNft ? 'NFT ' : ''}
          {isNft ? (hidden.length === 1 ? 'collection' : 'collections') : hidden.length === 1 ? 'token' : 'tokens'}{' '}
          hidden, as anyone can send this Safe {what}, and many of them are spam. Do not open web addresses in their
          names.{' '}
          <Button size="small" onClick={() => setIsOpen(!isOpen)}>
            {isOpen ? 'Hide' : 'Show'}
          </Button>
          <Collapse in={isOpen} unmountOnExit>
            <Table size="small">
              <TableBody>
                {hidden.map((row) => (
                  <HiddenRow key={row.address} row={row} />
                ))}
              </TableBody>
            </Table>
          </Collapse>
        </Alert>
      )}
    </>
  )
}

export default SwarmFoundTokens
