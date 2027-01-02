# Notsafe

[![License](https://img.shields.io/github/license/biafra23/not-safe)](https://github.com/biafra23/not-safe/blob/eternalsafe/LICENSE)
[![Tests](https://img.shields.io/github/actions/workflow/status/biafra23/not-safe/unit-tests.yml?branch=eternalsafe&label=tests)](https://github.com/biafra23/not-safe/actions/workflows/unit-tests.yml)

A wallet app for [Safe](https://safe.global) accounts that reads Ethereum mainnet from [Swarm](https://www.ethswarm.org), a peer-to-peer storage network, and checks what it reads in your browser. It asks no RPC provider and no server of its own what is in your Safe.

**This is an experimental version, and it has not been audited.** Start with a Safe that holds little, and compare what your wallet shows with what you meant to sign.

## Open it

- In any browser: [app.not-safe.eth.limo](https://app.not-safe.eth.limo)
- In [Freedom Browser](https://github.com/solardev-xyz/freedom-browser): `bzz://app.not-safe.eth`
- What it is, on one page: [not-safe.eth.limo](https://not-safe.eth.limo)

### Newest version

The newest version is always at the addresses above. The bottom of the settings shows the date of the copy you have open. A copy at another address is not updated.

## What is different from Eternal Safe

Notsafe is a modified version of [Eternal Safe](https://github.com/eternalsafe/wallet), which needs an RPC address for every network. What Notsafe does instead, on Ethereum mainnet:

- **It reads the chain from Swarm.** [eth2swarm](https://github.com/VesperBats/eth2swarm) publishes Ethereum's blocks and state there. The app reads them from your own Swarm node or a public gateway.
- **It checks them itself.** A light client in the browser follows Ethereum's signatures to a recent block. Owners, nonce and balances are proven against that block. Contract calls run in the browser too, in the EVM of [Myotis](https://github.com/VesperBats/myotis), compiled to WebAssembly.
- **It shows the history** of the Safe without an indexing service: transactions, the ETH and tokens it received, and calls with their names and arguments.
- **It shows tokens and NFTs, prices and ENS names**, all from data on Swarm, each with its age.
- **It can find Safes by the address of an owner.** An index on Swarm names them, and the app checks each one's owners against the newest state that the Swarm node has. The index can lack some, and where the app cannot read it, it only checks the Safes that you have added. Anyone can create a Safe that names a stranger as an owner, so not every Safe it finds is yours.

Not only on mainnet:

- **It helps to write contract calls**, from an ABI or a function's signature, and to upgrade a contract behind a proxy. On mainnet, that needs a build with [signing](#signing-on-mainnet).
- **It can be hosted at any path**, such as `/bzz/<reference>/` on a Swarm node, with `yarn build:swarm`.

Swarm is used for reading only. Your wallet signs, and it sends transactions through its own RPC.

[How mainnet from Swarm works](docs/mainnet-from-swarm.md) has the details, and [this is the diff to Eternal Safe](https://github.com/eternalsafe/wallet/compare/eternalsafe...biafra23:not-safe:eternalsafe). From Eternal Safe come the version without tracking and backend, and [Smart Links](docs/smart-links.md), with which owners pass on a transaction to collect signatures.

### Signing on mainnet

In the code of this branch, signing on Ethereum mainnet is switched off. The code for it is on the branch [`mainnet-signing`](https://github.com/biafra23/not-safe/tree/mainnet-signing), where `NEXT_PUBLIC_SWARM_SIGNING=true` switches it on for a build. The published app has it switched on. The source of some recent changes will be published later.

## Limits

- **A build works for about two weeks.** The light client starts from a block that is built into the app. When that block is too old to trust, mainnet stops loading, and you need a newer build. The app shows the date.
- **The newest part of the history is not final.** An index covers all but the last 20 to 60 minutes. The app reads those blocks itself, on a phone or in Freedom Browser only when you ask it to, or to find a transaction that you have sent. The history reaches back as far as the blocks on Swarm do. The app shows both ends.
- **Lists can have gaps.** An index says which transactions and tokens to look for. Each transaction that is shown with details is checked, but the app cannot tell whether the index left one out. ETH that a contract sent can leave no trace to find.
- **Signing needs fresh data.** The published app does not let you sign if its data is older than five minutes.
- **Data can be older.** Owners and the ETH balance are usually less than a minute old, and token balances a few minutes. If the Swarm node lacks newer data, both can be weeks old. The app says which block they are from.
- **It can be slow.** Through the public gateway, balances can take a minute to appear and prices several minutes.
- **Others are still involved.** The Swarm node you read from can see what you look up. Most browsers can't open `.eth` names, so the gateway eth.limo delivers the app to you, and you trust it to hand over the right files.
- **Only mainnet comes from Swarm.** Every other network needs an RPC address that you enter. Use one that you trust: what it says is not checked. You can also [add a network with a link](docs/custom-networks.md).

## Build and run it

You need Node.js 20.18 or newer and [Yarn 1](https://classic.yarnpkg.com). Newer versions of Yarn, npm and pnpm do not work here.

```bash
yarn
yarn start
```

The app is then at [localhost:3000](http://localhost:3000).

To build a copy that runs from any path, for example on Swarm:

```bash
yarn build:swarm
```

The files are in `out/`. Any static file server can show them, such as `python3 -m http.server 8080 -d out`.

This build stops if it could read mainnet for fewer than 10 days. Then it needs [a newer block to start from](docs/mainnet-from-swarm.md#a-new-build). That is why there is a new build about every two weeks. A plain `yarn build` only checks that if `NEXT_PUBLIC_IS_PRODUCTION` is set in the shell, not in `.env`.

### Environment variables

All of them are optional, except the date in a production build without git. Put them in a file `.env`, for which `.env.example` is a template.

| Variable                    | What it does                                                                                                                                                                                  |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NEXT_PUBLIC_IS_PRODUCTION` | `true` makes a production build. `yarn build:swarm` sets it                                                                                                                                   |
| `NEXT_PUBLIC_SAFE_VERSION`  | The newest version of the Safe contracts, 1.4.1 if not set                                                                                                                                    |
| `NEXT_PUBLIC_RELEASE_DATE`  | The date in the app's notice, such as 2026-12-28. If not set, that of the commit, or today where something is not committed. A production build without git, such as in Docker, needs it      |
| `NEXT_PUBLIC_SOURCE_COMMIT` | The commit or tag that the notice links as the source. If not set, the commit that is built, provided this repository has it and nothing is changed                                           |
| `NEXT_PUBLIC_WC_PROJECT_ID` | A project ID for [WalletConnect](https://docs.reown.com/cloud/relay). Without it, no wallet can be connected that way. To connect the Safe to other apps, one in the app's settings is enough |

### Checks

```bash
yarn lint
yarn test
```

`yarn prettier` formats the code. `yarn test:gateway` checks that the default IPFS gateway serves a token list, and needs the network.

### More

- [Ethereum mainnet from Swarm](docs/mainnet-from-swarm.md): what is read and checked, how to make a new build, and the data layer
- [Decoding transactions](docs/transaction-decoding.md) with the copy of the signature database
- [Code style](docs/code-style.md) and [contributing](CONTRIBUTING.md)
- The name and the subtitle are in `src/config/app.json` and `public/safe.webmanifest`

## Feedback

- **Bugs and ideas:** [open an issue](https://github.com/biafra23/not-safe/issues). Issues are public, so leave out addresses and links that you want to keep private.
- **Security problems:** [report them privately](https://github.com/biafra23/not-safe/security/advisories/new). See [SECURITY.md](SECURITY.md).

## Credits and license

Notsafe is built on [Eternal Safe](https://github.com/eternalsafe/wallet) by its contributors, a decentralized fork of [Safe{Wallet}](https://github.com/safe-global/safe-wallet-monorepo) v1.26.2 by Safe. It is not affiliated with either, and they are not responsible for it. What Eternal Safe changed in Safe{Wallet} at first is in [its old to-do list](todo.md).

It is free software under the [GPL-3.0](LICENSE), without any warranty.
