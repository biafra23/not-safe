# Fixing a vulnerability that is not public yet

> Adapted from eth2swarm's `.claude/agent/security-fixes.md` (commit `bfa8d77`) on
> 2026-12-22 at the owner's request. The procedure and its two periods carry over; the
> checks and the release steps are this repository's, and inherited code is new.
> `CLAUDE.md` (the always-loaded core) keeps a summary and points here.

> Read in full before you start work on a security issue that is not public yet: one the
> owner hands you in private, or **one you come across yourself** in code `eternalsafe`
> or upstream already ships, during other work or a review. For that last one, stop and
> tell the owner in the conversation before it appears anywhere on GitHub: in a commit, a PR
> or a review reply.

**The CI reviewer** (`claude-review`) can only post in public. For a flaw in code that
already ships, it posts no detail: neither the place nor the kind, only that it held back a
finding outside the diff, for a private session to look into. Even that is a signal, and it
is accepted. A flaw in the PR's own new code is not shipped yet and is reported as usual.

The standing Workflow points the other way: every work item gets a public PR. This procedure
replaces steps 3 to 5 of the Workflow for an embargoed fix, and step 1's branch (a local one,
never pushed), and nothing else. Every other rule in `CLAUDE.md` still applies, the hard
rules first.

## When it applies

- A vulnerability that is not public yet, in this repository's code, in upstream's
  (Eternal Safe, Safe{Wallet}), or in how this repository uses a dependency. In a
  wallet that includes anything that can make a user sign something other than what the
  screen shows, or that shows an unverified or failed read as a verified value.
- **Inherited code.** Most of this repository comes from Eternal Safe and Safe{Wallet}. A
  flaw there very likely affects their users too, and a public fix here discloses it. Say in
  the report whether the code is inherited. Whether and how those projects are told first is
  the owner's call, through their private channels. The same holds for a flaw in the copied
  eth2swarm worker (`public/ethswarm/`), which is fixed in eth2swarm under its rules.
- The owner decides whether a report is embargoed. One that turns out not to be a
  vulnerability, or that is already public (a published CVE in a dependency), takes the
  normal Workflow. Ask when unsure; never assume "not embargoed".

## Two periods: before the merge, and until it is made public

**Until the owner has merged the fix, nothing leaves the machine** but the patch and report
sent to the owner (step 5).

- **No push to any branch.** The session's designated branch is public too: a pushed commit
  is a disclosure, whatever its message says. This overrides the harness's "commit and push
  when done".
- No PR, issue, discussion, comment or review reply about it, on GitHub or anywhere else.
- Nothing goes to an external service: no gist, no paste site, no upload to Swarm or IPFS,
  no issue tracker of a dependency.

**From the merge until the owner has made it public, only the wording is held back.** Pushes
and PRs are normal again, but every one stays neutral: a branch name, commit message, code
comment, PR or release note says what changed ("validate X before Y"). It never says that it
was a vulnerability, how it is exploited, what it exposes or who reported it.

## Steps

1. **Check that the build runs here, before you code**: `yarn install --frozen-lockfile` and
   `yarn build`. If the session cannot build, say so to the owner at once: the fix is then
   built and tested where it can be.
2. **Code** the fix on a local branch off the current `eternalsafe`. Do not push it. Its
   commit messages, code comments and test names become permanent in `git log` at the merge:
   word them neutrally from the start.
3. **Run the checks locally**: those of `pull-requests.md`, "The checks". A check that ran
   nothing is "not run" in the report, never "passed". Add a test that fails without the fix
   and passes with it. That test is the reproduction and becomes public with the merge:
   whether it ships with the fix or follows later is the owner's disclosure decision, so ask,
   and keep it as a separate commit either way. A fix that adds or bumps a dependency names
   the packages and versions it moves in the report.
4. **Review** the diff with `/code-review`, locally (never `--comment`), and address its
   findings.
5. **Hand it to the owner.** Write the patch outside the checkout, where no `git add -A` can
   publish it: `git format-patch -o <directory outside the repository> origin/eternalsafe`.
   Write a short report beside it. It opens with **"not built"** if step 1 found no build.
   Then: the commit of `eternalsafe` the patch is based on, what the fix does, whether the
   code is inherited, and every check of step 3 as passed, failed, or not run with the
   reason. In a cloud session the container is not the owner's machine: send both with the
   host's file tool (`SendUserFile`, or what the host offers), never through GitHub.
6. **The owner merges**, from a security advisory's temporary private fork or as they choose.
   Never merge, and never enable auto-merge. The timing is the owner's: from the merge on the
   fix is public while no fixed release is out.
7. **After the merge, before the release**, the owner, or a session the owner asks, runs the
   checks on the merge commit, and reads the workflow runs where GitHub has any. A red result
   is fixed at once by a normal PR, in the neutral wording above. No `v*` tag goes on a commit
   whose checks are red or did not run, unless the only failure is a named outside one and the
   owner decides to go on in spite of it.
8. **Release and publish.** Tagging, uploading the fixed build, pointing an ENS name or feed
   at it, publishing an advisory and requesting a CVE are the owner's actions. Builds already
   on Swarm or IPFS cannot be recalled: name the affected references in the report, so the
   owner can warn about them.
