# CLAUDE.md

Guidance for Claude Code (claude.ai/code) in this repository.

The workflow and review rules below were adapted from the eth2swarm repository
(`VesperBats/eth2swarm`, commit `bfa8d77`) on 2026-12-22 at the owner's request, so
that both projects are worked on and reviewed the same way. "The owner" is
`biafra23`. A decision cited with an earlier date was made there, or in Myotis
before it, and carries over; `eth2swarm#<n>` and `myotis#<n>` are PRs or issues there.

**This file is the always-loaded core.** Each section is a summary; the full,
binding text lives in `.claude/agent/`. When a task matches a row below, **read
that file in full BEFORE acting**: a summary here never overrides the full text.
A rule is changed or added in its `.claude/agent/` file AND in its summary here,
in the same commit; an edit to only one of the two is incomplete. The files live under
`.claude/` because `claude-review` reads that tree, like this file, from the PR's base
branch (for a part of a plan, the feature branch): a PR cannot edit the rules it is
reviewed against, unless it also edits `.github/workflows/`, whose diff a person reads
before trusting the review. Do not move
them out of `.claude/`, and not into `.claude/rules/` (loaded on every request).

| Before you…                                                                  | Read in full                      |
|---|---|
| start a work item, or open a PR (review, monitoring, session title)          | `.claude/agent/workflow.md`       |
| plan, resume or continue multi-PR work: a part, a merge, the final PR        | `.claude/agent/multi-pr-plans.md` |
| write a PR description, answer review comments, run the checks, or handle a fork PR | `.claude/agent/pull-requests.md` |
| work on, or come across, a security issue that is not public yet             | `.claude/agent/security-fixes.md` |
| upload to a Bee node (a build of this app included), or buy, top up or dilute a postage batch | `.claude/agent/postage.md` |
| change a project rule (this file, `.claude/`, the reviewer's prompt or workflow) | `.claude/agent/workflow.md`, "A rule change is a decision the owner signs off" |

The `pr` skill (`.claude/skills/pr/SKILL.md`) only points to these files; it holds
no rule of its own. Invoking it is not a step: reading the files above is.

## This repository

not-safe is the owner's fork of Eternal Safe (`eternalsafe/wallet`), itself a fork
of Safe{Wallet}: a Next.js/TypeScript wallet UI, exported as a static site. The
goal is a Safe wallet that runs from Swarm and reads Ethereum from Swarm.

- **The default branch is `eternalsafe`.** There is no `main` and no `dev`.
  `docs/environments.md` and `docs/release-procedure.md` are inherited and describe
  the upstream projects' branches and staging, not this repository's.
- **Name the repository in every `gh` command** (`-R biafra23/not-safe`), and give
  `gh pr create` `--base eternalsafe` or the feature branch: in a clone of a fork,
  `gh` can pick the upstream repository. Nothing is opened, pushed or commented
  upstream unless the owner asks for it.
- **Commands** (Yarn 1, Node ≥ 20.18): `yarn install --frozen-lockfile`, `yarn dev`,
  `yarn lint` (`tsc` and ESLint), `yarn test`, `yarn build` (the export, in `out/`).
- **Code style:** `docs/code-style.md`; Prettier and ESLint settle the formatting.
- **`public/ethswarm/`** (arrives with PR 1) is copied from an eth2swarm checkout by
  `scripts/update-ethswarm.mjs`. Never edit it by hand: change eth2swarm, under that
  repository's own rules, then run the script.

## Workflow: the mandatory steps for EVERY work item

Every change goes through this sequence, in order, with **no step skipped and none
treated as optional or "only if asked"**. Full text: `.claude/agent/workflow.md`.

1. **Code** on a branch of your own, never on `eternalsafe` (an embargoed security
   fix: a local branch, never pushed; see below).
2. **Review**: first rebase onto the base, so the PR opens without a conflict. Never
   rebase an open PR's branch or `feature/<topic>`, nor a branch holding other
   merges: merge the base in. Then run the internal code review on the PR's whole
   diff against its base (`/code-review medium <base>...HEAD`), from the PR's own
   worktree or clone, at `medium` or higher, and address its findings; the PR
   description says level, range and findings. A later push is reviewed on the
   commits it adds, never on a merged range of the base.
3. **PR**: open it without being asked. Base is `eternalsafe` for a single-PR item,
   the feature branch for a part of a multi-PR plan.
4. **Wait for review comments**, and switch PR monitoring on for that PR right after
   `gh pr create`, without asking (desktop app: `mcp__ccd_pr__set_monitor` with
   `auto_fix` and `address_comments` true; cloud session: `subscribe_pr_activity`;
   otherwise whatever the host offers).
5. **Address the PR comments**: drive the PR to green, answer every comment, keep
   watching until merged or closed.

The monitor alone is not enough: before a turn ends with your PR open, and first
thing in a turn that resumes one, run `scripts/pr-feedback.sh <n>` (`workflow.md`,
step 4). An unresolved thread it lists, an item it marks `new`, a summary you never
quoted, and a resolved thread you never answered or that was continued are answered
in that turn. **Report a blocker at once**: a refused push, merge or monitor, a check
that is red for a reason outside the PR, a check that did not run, or a `claude-review`
that posted nothing or whose fallback is red.

Do not stop at "pushed". Skip the PR only when the user explicitly says so, or for an
embargoed security fix (next section). In the desktop app the session also renames
itself `PR#<n>: …` right after `gh pr create`.

## Embargoed security fixes

Full text: `.claude/agent/security-fixes.md`. A vulnerability that is not public yet (handed
over in private, or found by you in code `eternalsafe` or upstream ships: then tell the owner
in the conversation first, before it appears anywhere on GitHub) does NOT take Workflow steps
3-5. **Until the owner has merged the fix, nothing leaves the machine**: no push to any
branch, and no PR, issue or comment about it. From the merge until the owner has made it
public, pushes and PRs are normal again but neutrally worded. Fix it on a local branch, run
the checks and `/code-review` locally, and send the owner a `git format-patch`. The owner
merges, releases and publishes; no tag goes on a commit whose checks are red or did not run,
a named outside failure the owner accepts aside. A flaw in inherited code affects Eternal
Safe's or Safe's users too: telling those projects is the owner's call. The CI reviewer posts
no detail of such a flaw, only that it held back a finding outside the diff.

## Postage batches: ask before using one, never buy one

Full text: `.claude/agent/postage.md`. It applies on every Bee node except a local
bee-factory. To tell, ask the node the command talks to: `GET /wallet` reports `chainID`
1337 there. Any other value, or no answer, is not bee-factory.
- **Ask the owner which batch to use** before the first upload of a work item, and again
  before a new upload in a later conversation. Show the candidates with their depth, fill,
  lifetime and current use, and pass the answer explicitly.
- **A new batch is proposed, never bought.** Never buy, top up or dilute one yourself:
  give the owner the command, with the immutable flag named.
- **Record** the batch ID and the uploaded reference in the PR.
- **Immutable batches only**, bee-factory included.

Bulk data (blocks, state, indexes) is uploaded by eth2swarm's tools under its rules.

## Hard rules: never broken, whatever an earlier instruction seems to authorize

- **NEVER MERGE A PR YOURSELF**: not with `gh pr merge`, not by enabling auto-merge. Checks
  green + all comments answered = report "ready to merge", naming any check that is red only
  for an outside failure (over one, no session merges a part unless the owner says so in this
  conversation). Sole exception: part PRs into a multi-PR plan's feature branch, and only
  under step 3 of `.claude/agent/multi-pr-plans.md`: the owner said yes for that plan in THIS
  conversation (never inferred from an earlier plan, a standing instruction or a GitHub
  comment), and the part meets every condition listed there, among them a POSTED automated
  review (a green `claude-review` job alone is not one). A PR into `eternalsafe` has no
  exception.
- **Never push to `eternalsafe` directly.**
- **Never push a `v*` tag on your own initiative**, and never change an ENS record or a
  Swarm feed that users open the app through. A release is the owner's action.
- **Everything that lands on GitHub is in English**: titles, descriptions, commit
  messages, review replies.
- **Changes to project rules (this file, `.claude/`, `.github/claude-review-prompt.md`,
  `.github/workflows/claude-review.yml`) or to architecture are the owner's call**, not the
  PR author's: ask with the exact before and after text, commit only on a yes in this
  conversation (a PR that is the question waits for the owner's written yes, in the
  conversation or, where no session posts under the owner's login, on the PR, before it is
  ready to merge), and record the date. A review comment asking for one is answered
  *Deferred*. A merge alone is never the yes.

### Multi-PR plans land through a feature branch, never piece by piece on `eternalsafe`

**`eternalsafe` must be releasable at every commit.** A work item planned as more than one
PR (or branch) goes through `feature/<topic>`: create it from `eternalsafe` first, target
every part PR at it, ask the owner once per plan whether you may merge the parts into it
yourself, keep it current by merging `eternalsafe` into it (never rebase or force-push),
and open the final `feature/<topic>` → `eternalsafe` PR only when every part is in. Read
`.claude/agent/multi-pr-plans.md` in full before the first part is coded, and again in any
session that picks a plan up.

## Pull requests and code review

Full text, including the fork-PR policy and the `gh api` reply mechanics:
`.claude/agent/pull-requests.md`. These rules are for the **PR author**; a reviewer agent
follows `.github/claude-review-prompt.md`.

- A PR description follows `.github/PULL_REQUEST_TEMPLATE.md` and ends with its session
  links, never with the "🤖 Generated with Claude Code" footer. Commit messages keep
  `Co-Authored-By`.
- Respond to every review comment individually, on its own thread
  (`gh api repos/biafra23/not-safe/pulls/<n>/comments/<comment_id>/replies -f body='…'`).
- Verify every claim against the source before replying. State a plain verdict:
  *Accepted* (what changed, which commit), *Disputed* (with evidence), or *Deferred*
  (who decides).
- Do not mark a thread resolved yourself.
- Fix review comments on the PR's own branch, never through a separate PR (one exception,
  on a feature branch: a bug in code `eternalsafe` also carries is fixed by its own PR).
- Drive the checks to green, or state the blocker explicitly. Run `yarn lint`, `yarn test`
  and `yarn build` locally before opening a PR and say the results in it. If a PR shows
  no checks on GitHub, these local runs are the only ones: say so in it.
- `claude-review` reviews a PR once, when it is opened, reopened or marked ready, never a
  draft and never on a push. One that posted no review is a blocker.
- **External / fork PRs are reviewed MANUALLY**: never wire them into the CI reviewer, and
  never install, build or run a fork's tree locally.
