# Ethereum mainnet from Swarm

Ethereum mainnet is not read through an RPC. [eth2swarm](https://github.com/VesperBats/eth2swarm) reads its blocks and state from [Swarm](https://www.ethswarm.org), checks them against a light client and runs the calls in an EVM, all in a worker in your browser. On all other networks the app relies completely on the RPC URL that the user enters. Public ones are often too slow or too limited: a private one or an own node is better.

- **Read-only in this branch.** Signing and executing are switched off on mainnet here. For the published app, see [Signing on mainnet](../README.md#signing-on-mainnet).
- **One block for all of a Safe.** Owners, threshold, nonce, modules, guard and ETH balance are those of the newest block that can be verified, usually less than a minute old when it is read. The banner names it with its time, and says if it is not final yet: a reorganisation of the chain could still take it away. While the page is looked at, all of it is read again every minute at a newer block, and replaced together. Token balances follow every five minutes, with their own block, as each takes as many reads as the Safe itself. The history says how many newer transactions the nonce counts where it does not list them. eth2swarm publishes a snapshot of the whole state every few weeks, and since then a version of what each block changed. If this node has no newer state, or something that is needed is missing or does not verify, all of it comes from the snapshot: the app goes back as a whole, says why and offers to try again. It never fills a gap with an older value. Next to that, and with their own dates, it shows the prices and the ENS names of addresses as of the snapshot, and where it had to go back to the snapshot, the newest ETH balance.
- **Safes by an owner.** On the start page, "Find Safes by an owner's address" asks eth2swarm's index `control1`. The built-in list names no publisher of it, so it needs an update of the catalog (see "Where the data is" below) that does, as those since 29 December 2026 do. Without one, or where the index cannot be read, the page says so and checks only the Safes that you have added. The index only says where to look: the owners of each Safe it names are read at the newest block that the node has the state of, and only those that have the address as an owner are listed. It can lack some, and anyone can create a Safe that names a stranger as an owner, so the page says both, puts the Safes that you have added first and adds none by itself.
- **A newer state costs more reads:** about 100 for each account and 100 to 200 for a token's balance, against about 5 in the snapshot. So a listed or well-known token that the Safe had none of at the snapshot is only asked for if a transaction since has an event of it that names the Safe. The index says which transactions there are, and may leave one out, or the node may lack one. So the assets page never calls its list complete, and offers to check all well-known tokens. In a Freedom Browser that the user did not connect to the site, which allows few reads, the snapshot is used.
- **A copy works on mainnet for about two weeks.** Its light client starts from a block that is built in, and refuses it once it is too old. The banner shows until when. After that a browser that used the copy lately can go on, and all others need a newer copy: there is no RPC to fall back to. Production builds fail when fewer than 10 days are left (`scripts/check-swarm-anchor.mjs`), but not where only `.env` says that it is one.
- **The history** has the Safe's executed transactions, those of its modules, and the ETH and tokens it received, from the first block on Swarm to the newest one. An index names those in final blocks, up to 20 to 60 minutes ago. That it leaves none out is its publisher's word, but each transaction shown with details is read from its verified block. One whose block the node does not have is listed as not verified, with what the index says about it and an estimated time. ETH that a module sent is shown in two cases: where the Safe logs the calls of its modules (the L2 versions; not for a `DELEGATECALL`), and where the module of the spending limits logs the payment. Elsewhere it leaves no trace in the receipts and is not shown, and neither is ETH that another contract sent to a Safe older than version 1.3.0.
- **The newest transactions**, after the end of that index, are looked for while the history is open, or while a transaction that this browser sent is waited for. They are marked as not final yet, with their block and its time. Each look starts at the newest block, so one that the chain dropped goes from the list with the next. The publisher of the newest blocks has an index of them as well since 30 December 2026, which names them with a few dozen reads: it is asked by itself everywhere. It leaves out what reaches the Safe only through another contract. Where the node does not have that index or is slow with it, or the index does not name a transaction that was sent, each block is read, 0.1 to 0.15 MB for each, so 10 to 45 MB in all: by itself on a computer, and with a button on a small screen, in Freedom Browser, which limits reads, and where the browser is told to save data. A transaction that this browser sent is looked for without the button there too.
- **Calls are decoded in the app** with the ABIs of the Safe contracts and of tokens, and else with the copy of the 4byte signature database in `public/signatures/`. No service is asked. What neither knows is shown as raw data.
- **Swarm node.** It is found automatically, or set in Settings → Environment variables. It has to hold the whole state. The public gateway `api.gateway.ethswarm.org` is the last choice, and is asked as soon as the app opens on mainnet.
- **Debug log.** Opened with `?debug=1`, the app writes to the browser's console what it reads from Swarm, from where, how long that took, and what the wasm modules compute. Single reads are in the level "Verbose". It holds for the tab, until `?debug=0`. Settings → Environment variables then has a button that copies the last lines. They are sent nowhere.
- **Where the data is** comes from [eth2swarm's catalog](https://github.com/VesperBats/eth2swarm/blob/main/docs/catalog-feed.md), a signed list of who publishes which part of it. The app reads it from the Swarm node in use before anything else and checks its signature against the owner in `src/services/ethswarm/catalog.ts`. On an origin of its own the app keeps it and reads it again after a day; if that fails, takes too long or finds a newer update only in part, the kept one stays in use on a node that had the catalog before, and the banner says since when. A node without the catalog, one that is too slow at the first read, or an update older than this copy of the app leaves the built-in list (`public/ethswarm/config.json` and `public/ethswarm-older.json`) in use, which the banner says with the reason. For ranges of blocks and address indexes that no longer grow, and for the state, the built-in publishers are also asked where a node lacks what the catalog names. If the state cannot be read at all with the catalog, the app starts again with the built-in list. The catalog only says where to look: a false one can hide data or name an index that leaves transactions out, but it can forge no balance, block or transaction. The block that the light client starts from is never taken from it.
- **A failed read is never shown as an empty value:** the banner lists the reads that failed.

## A new build

A release is due at least every two weeks. For each, set the light client's start to the newest period:

1. `node scripts/update-swarm-anchor.mjs` changes `public/ethswarm/config.json` and `SOURCE.json`, but only if two unrelated public beacon nodes give the same root for the first block of the period. If they differ, stop and find out why. A new period starts about every 27 hours, and its first block is final about 15 minutes later.
2. Compare the root with the one that eth2swarm's `lc1` publisher names for the period. The script does so when it gets `<period> <root>`.
3. `node scripts/update-swarm-catalog.mjs` sets `CATALOG.from` in `src/services/ethswarm/catalog.ts` to the newest update of eth2swarm's catalog, so that no node can pass off an older one.
4. Build, and open a Safe in a new browser profile. This fails when the bootstrap of the period is not on Swarm yet; then take the period before.

### Updating the Uniswap token list

The "Uniswap Labs" token list ships with the app and is as old as the `@uniswap/default-token-list` version in `package.json`. To update it, for example before a release:

```
yarn add --exact @uniswap/default-token-list@latest
yarn test
yarn build
grep -rl "Uniswap Labs Default" out/_next/static --include="*.js"
```

The last command must print one file. The unit tests do not notice when the build drops the list.

## The data layer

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
