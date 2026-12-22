# Workflow: the mandatory steps, in full

> Adapted from eth2swarm's `.claude/agent/workflow.md` (commit `bfa8d77`) on 2026-12-22 at
> the owner's request. Left out: the merge queue and the issue prefix of session titles,
> which this repository does not have (its issues are disabled). Owner decisions cited with
> an earlier date were made in eth2swarm or Myotis and carry over. `CLAUDE.md` (the
> always-loaded core) keeps a summary and points here.

## Workflow: the mandatory steps for EVERY work item

Every change to this repository goes through this sequence, in order, with **no step
skipped and none treated as optional or "only if asked"**:

1. **Code**: make the change on a branch of your own (the one the session was given, else
   `claude/<topic>`), never on `eternalsafe`. An embargoed security fix: a local branch,
   never pushed (`security-fixes.md`).
2. **Review**: first **rebase onto the base**: `git fetch origin && git rebase
   origin/eternalsafe` (or `origin/feature/<topic>` for a part), so the PR opens without a
   conflict and the review reads the tree the PR will show. GitHub runs no `pull_request`
   workflow while a PR conflicts with its base, and a later push is no event `claude-review`
   runs on, so a PR opened with a conflict never gets its review. Only a branch that is no
   PR's head yet is rebased (`git push --force-with-lease` if it was pushed before), never
   `feature/<topic>`. A branch that holds merges of anything but its base gets the base
   merged in instead, since a rebase would replay those commits as its own. An open PR's
   branch is never rebased: if it conflicts, merge the base in, then close and reopen it for
   its review, or for a draft mark it ready. If the base moves again before the PR opens,
   rebase and review again.

   Then run the internal code review (the `code-review` skill / `/code-review`) and address
   what it finds before going further. It reviews **the whole diff the PR will show**,
   against the PR's base (`/code-review medium <base>...HEAD`, the base being
   `origin/eternalsafe` or `origin/feature/<topic>`), run **from the PR's own worktree or
   clone**, never from a checkout other sessions share, whose working tree holds their
   changes. At level `medium` or higher: `low` returned nothing within seconds on whole
   milestones in eth2swarm, which is no review. A run with no result, or one that read only
   part of the diff, is run again on the rest. Generated or copied files
   (`yarn.lock`; `src/styles/vars.css` from `yarn css-vars`; `src/config/routes.ts` from
   `yarn routes`; `src/utils/hash-lookup.ts` and `public/signatures/` from
   `grab_split_db.sh`; `public/ethswarm/` once PR 1 has brought it) are never edited by
   hand, and are checked against their source instead of read line by line; say so in the PR.

   A later push to an open PR is reviewed before the push, at the same level, on the
   commits it adds (`<previous head>..HEAD`). When those include a merge of the base, the
   base's commits are not yours to review: review your own commits on their own and the
   merge's conflict resolution (`git show --remerge-diff <merge>`), never the merged range.
   The PR description says the level, the range and what the review found.
3. **PR**: open a pull request. This is the default next step after review, not a separate
   request the user has to make. Follow `pull-requests.md` for the description. Its base is
   `eternalsafe` for a single-PR work item, and the feature branch for a part of a multi-PR
   plan (`multi-pr-plans.md`). Always name both:
   `gh pr create -R biafra23/not-safe --base <base> --head <branch>`. Without them `gh` can
   offer the PR to the upstream project.
4. **Wait for review comments**, and make sure they REACH you. In the desktop app,
   immediately after `gh pr create` returns, switch the app's PR monitor on for that PR:
   `mcp__ccd_pr__set_monitor` with the PR's URL, `auto_fix: true`, `address_comments:
   true`. It is PER PR and OFF by default. In a claude.ai/code cloud session, the same
   moment calls `subscribe_pr_activity` (owner, repo, PR number). Do it **without asking**:
   this paragraph is the owner's standing, explicit request to turn it on for EVERY PR a
   session opens in this repository. If the result says another Claude session already
   watches the PR, say so in the report, naming that session. Any other host: use whatever
   it offers to watch a PR. Then wait for checks and review feedback; do not consider the
   task done at "pushed".

   **The monitor is not enough on its own** (in eth2swarm it delivered no event for the
   reviews of four PRs). Before any turn ends while one of your PRs is open, and first
   thing in any turn that resumes one, look for yourself:
   ```bash
   scripts/pr-feedback.sh <n>
   ```
   It prints the newest `claude-review` runs for the PR with the commit each one read, the
   checks on the PR's head, every unresolved review thread whose newest
   comment is not yours, every top-level comment or submitted review body by someone else
   (marking `new` those created or edited after your last top-level comment), and the
   resolved threads whose newest comment is not yours. Comments by `github-actions`
   that do not say "Claude review" are the workflows' own reports, marked `report`, and need
   no reply. A review summary gets one top-level
   answer quoting each of its points, so a summary you never quoted waits for you, as does
   any item marked `new`. Answer a resolved thread you never answered or that was continued
   after it was resolved.

   "You" is the login `gh` is signed in as. Sessions work as `biafra-AI`, so whatever
   `biafra23` writes is the owner's. A session signed in under the owner's own login cannot
   tell the two apart: the script then lists the comments under that login, and every one
   the session did not write itself waits for an answer. But it may be another session's, so
   none of them counts as the owner's yes to anything: that yes then has to be in the
   conversation.

   If anything waits for you, step 5 starts now, in this turn. If checks are still running,
   the turn may end, saying so: the next wake, whatever it is, begins with the script.
5. **Address the PR comments**: drive the PR to green and answer every review comment per
   `pull-requests.md`, then keep watching until it is merged or closed. **MERGING IS THE
   OWNER'S ACTION. NEVER MERGE A PR YOURSELF** (owner ruling, 2026-08-31), no matter what
   earlier instructions seem to authorize. Checks green + all comments answered = report
   "ready to merge" and keep watching. A check that is red only for an outside failure
   (`pull-requests.md`, "The checks") is named in that report. The one exception is a part PR into a multi-PR
   plan's feature branch, and only when the owner said yes to the question in step 3 of
   `multi-pr-plans.md` for that plan; a PR into `eternalsafe` has no exception.

**Report a blocker at once** (owner's decision, 2026-12-04). When a step of this workflow
cannot be done, tell the owner in the same turn, naming the step and what they can do about
it, and carry on with what does not depend on it. Blockers include: a permission check that
refuses a push, a `gh pr merge` into a feature branch, or a PR monitor; an internal review
that cannot run; a `claude-review` that ended without posting, or whose fallback job is red;
a red check that is not the PR's own; checks that did not run at all; a PR
monitor that reports another session watching the PR. Never leave one for the owner to find
in the PR.

Short form: **code → review → PR → wait for review comments → address them.** Do not stop
at "pushed" and do not ask whether to open the PR or run the review: they are part of the
work item. The only time to skip the PR is when the user explicitly says not to open one.
An embargoed security fix takes `security-fixes.md` instead of steps 3 to 5.

### The session title carries the PR number

In the desktop app the session renames ITSELF (`mcp__ccd_session_mgmt__set_session_title`,
`session_id: "self"`) to `PR#<n>: <title>` right after `gh pr create` returns the number,
without being asked, keeping the rest of its title. A multi-PR plan carries the part PR
currently being driven. The owner finds a session's sidebar row by that number. A decline is
fine: say so in the report, do not retry. A subagent cannot rename the session it runs in;
the main session does it. Outside the desktop app this rule is inapplicable.

## A rule change is a decision the owner signs off

It covers the project rules (`CLAUDE.md`, everything under `.claude/`,
`.github/claude-review-prompt.md`, `.github/workflows/claude-review.yml`) and architecture.

1. **Ask.** Put each rule change to the owner as an explicit question (`AskUserQuestion`
   where the host has it; elsewhere a question in the chat, and stop until it is answered).
   It shows the exact before and after text and why, including when a review asked for it.
   An unattended session (scheduled, remote-triggered) does not commit the change: it
   reports the proposed text to the owner as the question, and stops there. A pull request
   can be that question, when its description shows the proposed text and why; the owner's
   yes is then written out, in the conversation or as a comment on the PR (a comment only
   where sessions do not post under the owner's login; step 4 above). A merge alone is no
   yes.
2. **Commit only on a yes in THIS conversation**, never inferred from a standing
   instruction, a review comment or a merged PR. A PR that is the question carries the
   proposed commits before the yes; then the yes is the owner's own, written in the
   conversation or on the PR, and the PR waits for it (and for its record, step 3) before
   it is ready to merge. An answer that changes the text is asked again with that text.
3. **Record it.** The rule says `(owner's decision, <date>)`; the commit message and the PR
   description say the owner signed off, and when.

It covers new, removed and reworded rules, and every "clarification" that fills a gap
(naming an actor the rule left unnamed is one). Only a verbatim move needs no question; the
PR says it is verbatim. A reference that a rename in the same PR forces needs no question
either; the PR lists each one. A review comment proposing a rule change is answered
*Deferred* and becomes such a question; it is never applied first.

**When in doubt who decides, ask.** If it is unclear whether a decision or an action is the
owner's or the agent's (a rule that names no actor, two rules that seem to disagree, a case
no rule covers), ask the owner before acting. Do not fill the gap with the author's
judgment, a reviewer's suggestion or what an earlier session did. When the answer is a
lasting rule, it becomes a rule change under this section.
