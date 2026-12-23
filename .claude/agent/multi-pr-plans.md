# Multi-PR plans

> Adapted from eth2swarm's `.claude/agent/multi-pr-plans.md` (commit `bfa8d77`) on
> 2026-12-22 at the owner's request. Left out: the merge queue, which this
> repository does not have. Owner decisions cited with an earlier date
> were made in Myotis and carry over; `myotis#<n>` is a PR of that repository.
> `CLAUDE.md` (the always-loaded core) keeps a summary and points here.
> "The workflow" means `workflow.md`; the review rules are in `pull-requests.md`.

## Multi-PR plans land through a feature branch, never piece by piece on `eternalsafe`

**`eternalsafe` must be releasable at every commit** (owner ruling, 2026-09-30): a release
cut from its head at any moment must not ship half a feature. So a work item **planned as
more than one PR (or more than one branch)** does not merge into `eternalsafe` part by part:

1. **Create the feature branch first**, from the current `eternalsafe`, before the first
   part is coded: `git fetch origin eternalsafe && git push origin
   origin/eternalsafe:refs/heads/feature/<topic>`. This rule is the permission to create it
   and to push to it as described here.
2. **Every part PR targets the feature branch, not `eternalsafe`**, and goes through the
   full workflow like any other PR. Each part branches from the feature branch's current
   head, also where a generic instruction says to restart from the default branch. Open each
   part's description with "Part k/n of `feature/<topic>`" and list the parts still to come,
   so a later session can pick the plan up from GitHub alone.
3. **Ask the owner, once per plan and before the first part is coded, whether you may merge
   the part PRs into the feature branch yourself**, i.e. work through every part without
   interaction until the last one is merged into `feature/<topic>` (owner ruling,
   2026-09-30). Ask it together with the plan itself. The answer covers that one plan: never
   infer it from an earlier plan's answer, a standing instruction, or a comment on GitHub.
   A later session resuming the plan without that answer in its own conversation treats it
   as "no answer yet" and may ask again.
   - **Yes** → merge each part into `feature/<topic>` yourself (a merge commit, not a squash
     or rebase; not by enabling auto-merge) once all of this holds:
     - `yarn lint`, `yarn test` and `yarn build` passed on its current head, and so did
       every check GitHub ran on it (or the only failure is a named outside one, and the
       owner said in this conversation to go on in spite of it);
     - no merge conflict;
     - the internal review of `workflow.md` step 2 covers its current head, its findings are
       addressed, and the PR description records its level, range and findings;
     - the automated review is POSTED on the PR and its findings are handled. A green
       `claude-review` job alone is not a review. Nor is a review of a head that has since
       moved beyond fixes for its findings and the other review comments: it runs once per
       PR, not on a push, and a re-run replays the original commit;
     - every review comment is answered on its thread, and there is no open
       changes-requested review.

     A part that misses one of these is not yours to merge: report what is missing and let
     the owner decide. Otherwise branch the next part from the new feature head and carry on.
   - **No, or no answer yet** → the owner merges each part. Report a green, answered part as
     "ready to merge into `feature/<topic>`"; the next part that depends on it waits for
     that merge.
   - Either way, **a PR into `eternalsafe` is never yours to merge**, the final PR of step 5
     included.
4. **Keep the feature branch current with `eternalsafe`** by merging `eternalsafe` into it,
   never by rebase or force-push (open part PRs are based on it), whenever `eternalsafe`
   moves in a way the feature has to absorb. A merge that went through **cleanly** may be
   pushed straight to the feature branch. "Cleanly" means more than "no conflict markers": a
   textually clean merge of two changes to the same file can still fail to compile
   (myotis#587), so run `yarn lint`, the affected tests and `yarn build` on the merged tree
   BEFORE pushing it. This is the only direct push this step allows; the final PR's review
   fixes are the other one (step 5). A merge that needed **conflict resolution**, or that
   passes only with a change, goes through a PR into the feature branch like a part, because
   the resolution is new code. When a part PR goes red in code it did not touch, check the
   last `eternalsafe` merge before blaming the part. A fix the feature needs in code
   `eternalsafe` also carries lands on `eternalsafe` as its own single PR and reaches the
   feature through this merge, not as a feature-only patch.
5. **Only when every planned part is merged into the feature branch**, open the final PR
   `feature/<topic>` → `eternalsafe`. It is an ordinary PR under the workflow: internal
   review of the whole combined diff, checks, reviewer comments, "ready to merge". The merge
   into `eternalsafe` is the owner's. The final PR's description links every part PR. **Its
   review comments are fixed on `feature/<topic>` itself** (step 4's exception for a bug in
   code `eternalsafe` also carries aside): commit on the feature branch, push, answer each
   thread with the commit, and NEVER through another part PR (owner ruling, 2026-10-09:
   that only adds a merge-ordering trap, the final PR being mergeable without its own
   fixes). Its review is the real gate, not a formality over parts already reviewed:
   `claude-review` reads its prompt and the rules from the PR's base, so part PRs were
   reviewed under the feature branch's copies, and this is the one PR held to
   `eternalsafe`'s.

A **single-PR** fix or plan still targets `eternalsafe` directly; none of the above applies.
If a single-PR task grows a second PR before its first has merged, switch: create the feature
branch from `eternalsafe` and retarget the open PR's base to it. If a first part has already
landed on `eternalsafe` and left it unreleasable, tell the owner rather than stacking more
parts on it. Skipping the feature branch for a multi-PR plan is the owner's call for that
task, never the author's.

Part PRs get the Claude review because the `pull_request` trigger of `claude-review.yml` is
unscoped (any base branch); do not narrow it to `eternalsafe`. It runs the copy in the PR's
merge commit, so a feature branch without that workflow or its prompt gives its parts no
review: merge `eternalsafe` into it, then get the reviews of its open part PRs as
described in `pull-requests.md`, "The checks".
