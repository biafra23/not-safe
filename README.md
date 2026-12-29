# Notsafe

[![License](https://img.shields.io/github/license/biafra23/not-safe)](https://github.com/biafra23/not-safe/blob/eternalsafe/LICENSE)
[![Tests](https://img.shields.io/github/actions/workflow/status/biafra23/not-safe/unit-tests.yml?branch=eternalsafe&label=tests)](https://github.com/biafra23/not-safe/actions/workflows/unit-tests.yml)

A wallet for Safe accounts, served from Swarm. It reads Ethereum mainnet from [Swarm](https://www.ethswarm.org) and checks what it reads in your browser: no RPC and no backend.

It is a modified version of [Eternal Safe](https://github.com/eternalsafe/wallet), which is a decentralized fork of [Safe{Wallet}](https://github.com/safe-global/safe-wallet-monorepo), forked at v1.26.2. It is not affiliated with Safe or Eternal Safe. "Notsafe" is a working title: the name and the subtitle are in `src/config/app.json` and `public/safe.webmanifest`.

### Newest version

It is at [https://app.not-safe.eth.limo](https://app.not-safe.eth.limo), or `app.not-safe.eth` in a browser that knows ENS and Swarm. The notice at the bottom of a copy's imprint has its date. A copy at another address is not updated.

### Differences from Eternal Safe

What is different is described in [Ethereum mainnet from Swarm](#ethereum-mainnet-from-swarm), and [the diff is here](https://github.com/eternalsafe/wallet/compare/eternalsafe...biafra23:not-safe:eternalsafe).

## Differences from Safe{Wallet}

- No analytics/tracking
- No backend services needed, only an RPC URL
- Easily runs on IPFS or locally
- And more: [full list of changes](./todo.md)

You can view the diff from the original Safe{Wallet} here: [https://github.com/eternalsafe/wallet/compare/eternalsafe..safe-global:safe-wallet-monorepo:v1.26.2](https://github.com/eternalsafe/wallet/compare/eternalsafe..safe-global:safe-wallet-monorepo:v1.26.2).  
**Note**: This diff is viewed backwards, i.e. additions in this diff are actually lines which are removed in the fork, and vice versa. [Seems to be a bug in GitHub](https://github.com/eternalsafe/wallet/issues/18#issuecomment-2558403419).

### Smart Links

The app uses Smart Links to collect signatures in the name of decentralization, without relying on backend proposal services or external APIs.

- A Smart Link is a URL with the Safe (`safe=...`) and an encoded transaction payload (`tx=...`).
- It is expected that signers share these links with other owners through Telegram, Discord, email, or similar channels.
- Each signer opens the link, reviews/signs, and re-shares the updated Smart Link so confirmations build up step by step.

How signatures build up:

1. The transaction (including known signatures) is serialized and URL-safe encoded into `tx`.
2. The receiver decodes it, computes the transaction hash (`txKey`), and stores it locally by `chainId -> safeAddress -> txKey`.
3. Opening the same transaction again merges signatures by signer address, so each re-shared link can carry more confirmations.
4. The UI then rewrites `?tx=...` to `?id=multisig_<safeAddress>_<txKey>` for a stable local reference.

Note: Smart Links are encoded, not encrypted. Share only with trusted signers.

### RPC

On all networks but Ethereum mainnet the app relies completely on the provided RPC URL. It is very important to provide a stable and performant RPC node. Typically, public RPC URLs are not sufficient, and it is recommended to run against a private RPC URL or your own node directly.

### Ethereum mainnet from Swarm

Ethereum mainnet is not read through an RPC. [eth2swarm](https://github.com/VesperBats/eth2swarm) reads its blocks and state from [Swarm](https://www.ethswarm.org), checks them against a light client and runs the calls in an EVM, all in a worker in your browser. All other networks use their RPC URL as described above.

- **Read-only.** Signing and executing are switched off on mainnet.
- **One block for all of a Safe.** Owners, threshold, nonce, modules, guard and ETH balance are those of the newest block that can be verified, usually less than a minute old when it is read. The banner names it with its time, and says if it is not final yet: a reorganisation of the chain could still take it away. While the page is looked at, all of it is read again every minute at a newer block, and replaced together. Token balances follow every five minutes, with their own block, as each takes as many reads as the Safe itself. The history ends at the newest final block that the index covers, 20 to 60 minutes behind, and says how many newer transactions the nonce counts where that is known. eth2swarm publishes a snapshot of the whole state every few weeks, and since then a version of what each block changed. If this node has no newer state, or something that is needed is missing or does not verify, all of it comes from the snapshot: the app goes back as a whole, says why and offers to try again. It never fills a gap with an older value. Next to that, and with their own dates, it shows the prices and the ENS names of addresses as of the snapshot, and where it had to go back to the snapshot, the newest ETH balance.
- **Safes by an owner.** On the start page, "Find Safes by an owner's address" asks eth2swarm's index `control1`, where a publisher of it is known. The index only says where to look: the owners of each Safe it names are read at the newest block, and only those that have the address as an owner are listed. It can lack some, and anyone can create a Safe that names a stranger as an owner, so the page says both, puts the Safes that you have added first and adds none by itself.
- **A newer state costs more reads:** about 100 for each account and 100 to 200 for a token's balance, against about 5 in the snapshot. So a listed or well-known token that the Safe had none of at the snapshot is only asked for if a transaction since has an event of it that names the Safe. The index says which transactions there are, and may leave one out, or the node may lack one. So the assets page never calls its list complete, and offers to check all well-known tokens. In a Freedom Browser that the user did not connect to the site, which allows few reads, the snapshot is used.
- **A copy works on mainnet for about two weeks.** Its light client starts from a block that is built in, and refuses it once it is too old. The banner shows until when. After that a browser that used the copy lately can go on, and all others need a newer copy: there is no RPC to fall back to. Production builds fail when fewer than 10 days are left (`scripts/check-swarm-anchor.mjs`).
- **The history** has the Safe's executed transactions, those of its modules, and the ETH and tokens it received, from the first block on Swarm to the newest final one. An index names them. That it leaves none out is its publisher's word, but each transaction shown with details is read from its verified block. One whose block the node does not have is listed as not verified, with what the index says about it and an estimated time. ETH that a module sent is shown in two cases: where the Safe logs the calls of its modules (the L2 versions; not for a `DELEGATECALL`), and where the module of the spending limits logs the payment. Elsewhere it leaves no trace in the receipts and is not shown, and neither is ETH that another contract sent to a Safe older than version 1.3.0.
- **Calls are decoded in the app** with the ABIs of the Safe contracts and of tokens, and else with the copy of the 4byte signature database in `public/signatures/`. No service is asked. What neither knows is shown as raw data.
- **Swarm node.** It is found automatically, or set in Settings → Environment variables. It has to hold the whole state. The public gateway `api.gateway.ethswarm.org` is the last choice, and is asked as soon as the app opens on mainnet.
- **Debug log.** Opened with `?debug=1`, the app writes to the browser's console what it reads from Swarm, from where, how long that took, and what the wasm modules compute. Single reads are in the level "Verbose". It holds for the tab, until `?debug=0`. Settings → Environment variables then has a button that copies the last lines. They are sent nowhere.
- **Where the data is** comes from [eth2swarm's catalog](https://github.com/VesperBats/eth2swarm/blob/main/docs/catalog-feed.md), a signed list of who publishes which part of it. The app reads it from the Swarm node in use before anything else and checks its signature against the owner in `src/services/ethswarm/catalog.ts`. On an origin of its own the app keeps it and reads it again after a day; if that fails, takes too long or finds a newer update only in part, the kept one stays in use on a node that had the catalog before, and the banner says since when. A node without the catalog, one that is too slow at the first read, or an update older than this copy of the app leaves the built-in list (`public/ethswarm/config.json` and `public/ethswarm-older.json`) in use, which the banner says with the reason. For ranges of blocks and address indexes that no longer grow, and for the state, the built-in publishers are also asked where a node lacks what the catalog names. If the state cannot be read at all with the catalog, the app starts again with the built-in list. The catalog only says where to look: a false one can hide data or name an index that leaves transactions out, but it can forge no balance, block or transaction. The block that the light client starts from is never taken from it.
- **A failed read is never shown as an empty value:** the banner lists the reads that failed.

A release is due at least every two weeks. For each, set the light client's start to the newest period:

1. `node scripts/update-swarm-anchor.mjs` changes `public/ethswarm/config.json` and `SOURCE.json`, but only if two unrelated public beacon nodes give the same root for the first block of the period. If they differ, stop and find out why. A new period starts about every 27 hours, and its first block is final about 15 minutes later.
2. Compare the root with the one that eth2swarm's `lc1` publisher names for the period. The script does so when it gets `<period> <root>`.
3. `node scripts/update-swarm-catalog.mjs` sets `CATALOG.from` in `src/services/ethswarm/catalog.ts` to the newest update of eth2swarm's catalog, so that no node can pass off an older one.
4. Build, and open a Safe in a new browser profile. This fails when the bootstrap of the period is not on Swarm yet; then take the period before.

`src/services/ethswarm/` holds the data layer: `client.ts` (the worker) and `reader.ts` (an EIP-1193 `request`) depend on no library, `provider.ts` adapts them to ethers 5. The worker in `public/ethswarm/` is copied from an eth2swarm checkout by `scripts/update-ethswarm.mjs`; `SOURCE.json` there records the commit.

The history goes further back with older sources of blocks (`blocks1`) and of the address index (`addr1`), which are published under other keys. They go into `public/ethswarm-older.json`, oldest first, without a gap or an overlap:

```json
{
  "blocks1": {
    "older": [
      { "owner": "0x…", "first": 25941843, "last": 26129408 },
      { "owner": ["0x…", "0x…"], "first": 26129409, "last": 26570379 }
    ],
    "newestOwner": "0x…",
    "newestFirst": 26570380
  },
  "addr1": {
    "older": [{ "owner": "0x…", "first": 0, "last": 26570367 }],
    "newestOwner": "0x…",
    "newestFirst": 26570368
  }
}
```

The catalog lists older sources too, so those here matter for nodes without it.

`newestOwner` and `newestFirst` are the owner and the first block of the source that is already in `public/ethswarm/config.json`. Where several owners published the same blocks, each to another node, name them all: the app takes the first that the node has. If their ranges differ, split them where one starts or ends. What is missing or wrong in the file is left out. A source may still be uploading: the app finds out how far its blocks reach, and lists the transactions in the others without details.

`state1Versions` in the same file is a list of owners who publish newer versions of the accounts than the snapshot. The app asks them where the one in `public/ethswarm/config.json` has nothing near the head on this node. It accepts versions up to a day behind. The state block can only be one whose publisher also has the contracts' storage.

### Adding Custom Networks

You can add custom networks by including network parameters in the URL. Here's an example for adding Base Sepolia as a testnet:

```
http://localhost:3000/?chainId=84532&chain=Base%20Sepolia&shortName=base-sepolia&rpc=https%3A%2F%2Fsepolia.base.org&currency=ETH&symbol=ETH&expAddr=https%3A%2F%2Fsepolia.basescan.org%2Faddress%2F%7B%7Baddress%7D%7D&expTx=https%3A%2F%2Fsepolia.basescan.org%2Ftx%2F%7B%7BtxHash%7D%7D&l2=true&testnet=true&multisendAddress=0x38869bf66a61cF6bDB996A6aE40D5853Fd43B526&multisendCallOnlyAddress=0x9641d764fc13c8B624c04430C7356C1C7C8102e2
```

Required URL parameters:

- `chainId`: The chain ID of the network
- `chain`: The name of the network (e.g. 'Base Sepolia')
- `shortName`: The short name of the network (e.g. 'base-sepolia')
- `rpc`: The RPC URL (must be URL-encoded)
- `currency`: The name of the native currency
- `symbol`: The symbol of the native currency

Optional URL parameters:

- `logo`: URL to the currency logo image (URL-encoded)
- `expAddr`: Block explorer URL template for addresses (URL-encoded)
- `expTx`: Block explorer URL template for transactions (URL-encoded)
- `multisendAddress`: Override the chain MultiSend contract address (must be a valid Ethereum address)
- `multisendCallOnlyAddress`: Override the chain MultiSendCallOnly contract address (must be a valid Ethereum address)
- `l2`: Whether the network is a Layer 2 network (boolean, defaults to false)
- `testnet`: Whether the network is a testnet (boolean, defaults to false)

Validation and safety notes:

- URL protocol allowlist is enforced: RPC must use `http`, `https`, `ws`, or `wss`; explorer/logo URLs must use `http` or `https`.
- If you provide one multisend override, you must provide both.
- Built-in networks can not be overridden via URL parameters.
- A confirmation prompt is required before any URL-based network/RPC change is applied.
- For explorer URLs, use `{{address}}` and `{{txHash}}` as placeholders that will be replaced with actual values.

## Contributing

Contributions, be it a bug report or a pull request, are very welcome. Please check our [contribution guidelines](CONTRIBUTING.md) beforehand.

## Getting started with local development

### Environment variables

Create a `.env` file with environment variables. You can use the `.env.example` file as a reference.

Here's the list of all the environment variables:

| Env variable                | Description                                                                                                                                                                                            |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `NEXT_PUBLIC_IS_PRODUCTION` | Set to `true` to build a minified production app                                                                                                                                                       |
| `NEXT_PUBLIC_SAFE_VERSION`  | The latest version of the Safe contract, defaults to 1.4.1                                                                                                                                             |
| `NEXT_PUBLIC_RELEASE_DATE`  | The date of the last change that the notice names, such as 2026-12-28. Else that of the commit, or today where something is not committed. A production build without git, such as in Docker, needs it |
| `NEXT_PUBLIC_SOURCE_COMMIT` | The commit or tag that the notice links as the source. Else the commit, if this repository has it and nothing is changed                                                                               |
| `NEXT_PUBLIC_WC_PROJECT_ID` | [WalletConnect v2](https://docs.walletconnect.com/2.0/cloud/relay) project ID                                                                                                                          |

If you don't provide some of the variables, the corresponding features will be disabled in the UI.

WalletConnect API key resolution order:

1. User-provided key saved in app settings
2. `NEXT_PUBLIC_WC_PROJECT_ID` from `.env`
3. Empty (WalletConnect disabled until a key is provided)

### Running the app locally

This project must be built and developed with **Yarn classic (1.x)**.  
Using Yarn 2+/Berry, npm, or pnpm is not supported.

Install the dependencies:

```bash
yarn
```

Run the development server:

```bash
yarn start
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the app.

## Local hash lookup for transaction decoding

The transaction decoder uses a local selector database in the browser. It does not depend on a remote decoding API in the normal flow.

### Files involved

- `public/signatures/export_chunk_*`: Pre-generated, compressed selector chunks served as static assets.
- `src/utils/hash-lookup.ts`: Generated lookup helper that maps a 4-byte selector (`0x12345678`) to the correct chunk file.
- `grab_split_db.sh`: Maintenance script used to rebuild selector chunks and regenerate `src/utils/hash-lookup.ts`.

### Runtime concept

1. The app extracts the first 4 bytes from calldata.
2. `src/utils/hash-lookup.ts` chooses the matching chunk by hash range.
3. The client fetches only that chunk from `/signatures/...`.
4. The chunk is decompressed client-side and searched for matching function signatures.
5. If no local match exists, raw calldata is shown.

This keeps decoding local and avoids downloading the full signature dataset up front.

### Rebuilding signature chunks

Use the script when you want to refresh the local selector dataset:

```bash
./grab_split_db.sh
```

The script:

1. Downloads signatures from the 4byte API.
2. Normalizes/sorts/deduplicates entries.
3. Splits the dataset into chunk files.
4. Compresses chunks.
5. Regenerates `src/utils/hash-lookup.ts` with updated hash ranges.

Required CLI tools include: `curl`, `sort`, `split`, `awk`, `zstd`, and `node`.

### Updating the Uniswap token list

The "Uniswap Labs" token list ships with the app and is as old as the `@uniswap/default-token-list` version in `package.json`. To update it, for example before a release:

```
yarn add --exact @uniswap/default-token-list@latest
yarn test
yarn build
grep -rl "Uniswap Labs Default" out/_next/static --include="*.js"
```

The last command must print one file. The unit tests do not notice when the build drops the list.

## Lint

ESLint:

```
yarn lint --fix
```

Prettier:

```
yarn prettier
```

## Tests

Unit tests:

```
yarn test --watch
```

Whether the default IPFS gateway serves a real custom token list (needs the network; not part of `yarn test`):

```
yarn test:gateway
```

## Component template

To create a new component from a template:

```
yarn cmp MyNewComponent
```

## Frameworks

This app is built using the following frameworks:

- [Safe Core SDK (Protocol Kit)](https://github.com/safe-global/safe-core-sdk)
- Next.js
- React
- Redux
- MUI
- ethers.js
- web3-onboard
