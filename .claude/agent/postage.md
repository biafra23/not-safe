# Postage batches: ask before using one, never buy one

> Adapted from eth2swarm's `.claude/agent/postage.md` (commit `bfa8d77`) on 2026-12-22 at
> the owner's request. Left out: the rules for index uploads, their resumes and batch
> sizing, and the exceptions for eth2swarm's rolling batches and mainnet head batch. None
> of those exceptions applies to work in this repository.
> `CLAUDE.md` (the always-loaded core) keeps a summary and points here.

**Scope.** Every Bee node that is not a local bee-factory (test below), for two kinds of
action:
- **Uploads that stamp chunks:** a build of this app, a file, a feed update, and any other
  request that sends a batch ID to Bee. Updating a feed (or an ENS record) that users open
  the app through is a release, and the owner's action whatever batch was approved.
- **Buying, topping up or diluting** a postage batch.

Bulk Ethereum data (blocks, state, indexes) is not uploaded from here: eth2swarm's tools do
that, under that repository's rules.

**Is it bee-factory? Ask the node.** Ask the very node the command will talk to:
`GET /wallet` on its API reports the chain it buys batches on as `chainID`.
- `1337` is bee-factory's dev chain, where batches cost nothing real.
- Any other value (Gnosis Chain is `100`), or no answer, means it is not bee-factory.
- Not a test: a port, a URL or a script's name. On the owner's machines the default ports
  belong to mainnet services.

**Exempt:** only nodes that pass that test. Rule 5 still applies there.

1. **Ask the owner which batch to use**, before the first such upload in a work item, and
   again before a new upload in a later conversation.
   - Show the candidates, each with its ID, label, depth, fullest bucket against capacity,
     immutable flag, remaining lifetime in days, and what already uses it. The source is
     Bee's `GET /stamps`.
   - Bee does not know what uses a batch. That comes from its label or from the IDs
     recorded under rule 3. Where neither says, show the use as unknown, never as unused.
   - Pass the answer explicitly in the upload. Never let a tool pick "the first usable
     batch".
2. **A new batch is proposed, never bought.** The proposal names the depth and why, the
   lifetime in days and why (how long the upload must stay retrievable), the cost at the
   current storage price, that it is immutable, and a label naming what it serves.
   - A batch is full when its fullest bucket is full: 2^(depth−16) chunks in each of
     65,536 buckets. What counts is the chunks the upload stamps.
   - A batch that holds eth2swarm's data serves that data only: never propose one of them
     for an app build.
3. **Never buy, top up or dilute a batch yourself.**
   - This covers Bee's API, `swarm-cli`, and a contract call alike. All of them spend the
     owner's funds (xBZZ, xDAI).
   - Give the owner the exact command and let them run it. A purchase command names the
     immutable flag explicitly, never relying on a default: the `immutable: true` header
     on Bee's API, or `swarm-cli`'s matching option.
   - Record the ID of every batch an upload used, with the Swarm reference it produced and
     the commit it was built from, in the PR description of the work item. Never a key or a
     URL with credentials. For an embargoed security fix they go into the report to the
     owner instead.
4. **An answer covers what it names**: those batches for that upload in that work item, in
   this conversation. Another batch, node or work item, or a later conversation, needs a
   new answer. It is never inferred from an earlier conversation, a standing instruction or
   a comment on GitHub.
5. **Immutable batches only, everywhere, bee-factory included.** A mutable batch whose
   bucket is full overwrites that bucket's oldest chunk, which silently breaks an earlier
   upload. Refuse a mutable batch, and say so.

An upload publishes: what is on Swarm can be fetched by anyone with the reference and
cannot be recalled. Check a build for secrets (`.env` values are compiled into it) before
it is uploaded.
