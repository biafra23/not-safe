#!/usr/bin/env bash
# What on a pull request still waits for its author's answer.
#
#   scripts/pr-feedback.sh <pr-number> [owner/repo]
#
# Prints the newest `claude-review` runs for this PR (each with the commit it read: a push
# starts no review), the checks on the PR's head, then every unresolved review thread whose newest
# comment is not yours, then every top-level comment and submitted review body by someone
# else, oldest first, marking `new` those created or edited after your last top-level
# comment. A thread listed, an item marked `new`, and a review summary you never quoted get
# an answer. Resolved threads whose newest comment is not yours come last, marked `new` when
# that comment is newer than your own last comment anywhere on the PR.
# `.claude/agent/workflow.md`, step 4, says when to run it.
#
# "You" is the login `gh` is signed in as; where the token may not ask for it (an
# installation token), the PR's author. Sessions here work as biafra-AI. Under the owner's
# own login GitHub cannot tell the two apart: the script then lists the comments under that
# login too. Comments by github-actions without "Claude review" near the start (REVIEW_MARK in
# claude-review.yml) are the workflows' reports (bundle size, coverage), edited on every push:
# they are marked `report`, never `new`, and need no reply. Reads the
# last 100 checks, threads, comments and reviews, and the last 50 comments of a thread, and
# warns when one of the first four has more. Needs `gh` and `jq`.
# Adapted from eth2swarm's scripts/pr-feedback.sh.
set -euo pipefail

command -v jq >/dev/null || { echo "pr-feedback.sh needs jq, which is not installed" >&2; exit 1; }

n=${1:?usage: scripts/pr-feedback.sh <pr-number> [owner/repo]}
repo=${2:-biafra23/not-safe}
project_owner=biafra23

pr=$(gh api graphql -f owner="${repo%/*}" -f name="${repo#*/}" -F n="$n" -f query='
query($owner: String!, $name: String!, $n: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $n) {
      author { login } state isDraft mergeable headRefName headRefOid
      commits(last: 1) { nodes { commit { statusCheckRollup { contexts(last: 100) {
        totalCount
        nodes {
          __typename
          ... on CheckRun { name status conclusion detailsUrl }
          ... on StatusContext { context state targetUrl }
        }
      } } } } }
      comments(last: 100) { totalCount nodes { author { login } createdAt lastEditedAt body } }
      reviews(last: 100) { totalCount nodes { author { login } state submittedAt lastEditedAt body } }
      reviewThreads(last: 100) {
        totalCount
        nodes {
          isResolved isOutdated path line originalLine
          first: comments(first: 1) { nodes { databaseId } }
          latest: comments(last: 50) { nodes { author { login } createdAt body } }
        }
      }
    }
  }
}')
me=$(gh api graphql -f query='{ viewer { login } }' --jq .data.viewer.login 2>/dev/null) \
  || me=$(jq -r '.data.repository.pullRequest.author.login // "ghost"' <<<"$pr")

echo "== claude-review runs for this PR"
branch=$(jq -r '.data.repository.pullRequest.headRefName' <<<"$pr")
if runs=$(gh api -X GET "repos/$repo/actions/workflows/claude-review.yml/runs" \
    -f event=pull_request -f per_page=20 -f branch="$branch" 2>/dev/null); then
  mine=$(jq -c --argjson n "$n" '[.workflow_runs[] | select(any(.pull_requests[]; .number == $n))][:3]' <<<"$runs")
  jq -r --arg state "$(jq -r .data.repository.pullRequest.state <<<"$pr")" 'if length == 0 then (if $state == "OPEN" then "(none)" else "(none; GitHub ties runs to open PRs only)" end) else .[] | "\(.created_at) read \(.head_sha[0:8]) \(.status) \(.conclusion // "-") \(.html_url)" end' <<<"$mine"
  # The jobs of a run that has not succeeded, so a red fallback shows by name.
  for id in $(jq -r '.[] | select(.conclusion != "success" and .conclusion != "skipped") | .id' <<<"$mine"); do
    echo "  jobs of $id:"
    gh api "repos/$repo/actions/runs/$id/jobs" --jq '.jobs[] | "  job \(.name): \(.conclusion // .status)"' \
      || echo "  run $id: its jobs could not be read"
  done
else
  echo "(not readable: GitHub knows no claude-review workflow yet, or Actions is off)"
fi

jq -r --arg me "${me%"[bot]"}" --arg project_owner "$project_owner" '
  def who: (.author.login // "ghost") | sub("\\[bot\\]$"; "");
  def first_line: split("\n")[0] | gsub("[[:cntrl:]]"; " ") | .[0:70];
  .data.repository.pullRequest as $pr
  | ($pr.commits.nodes[0].commit.statusCheckRollup.contexts // {totalCount: 0, nodes: []}) as $checks
  | ($pr.reviewThreads.nodes | map(.latest.nodes[-1] + {thread: .})) as $threads
  | ([$pr.comments.nodes[] | {who: who, at: .createdAt, seen: ([.createdAt, .lastEditedAt // ""] | max), body}]
     + [$pr.reviews.nodes[] | select(.submittedAt != null and ((.body // "") != "" or .state == "CHANGES_REQUESTED"))
        | {who: who, at: .submittedAt, seen: ([.submittedAt, .lastEditedAt // ""] | max), body: "[\(.state)] \(.body)"}]) as $top
  | ([$top[] | select(.who == $me) | .at] | max // "") as $mine_top
  | ([$mine_top, ($pr.reviewThreads.nodes[].latest.nodes[] | select(who == $me) | .createdAt)] | max) as $mine_any
  | def thread_line($new):
      .thread as $t
      | "\(if $new and .createdAt > $mine_any then "new " else "" end)\($t.first.nodes[0].databaseId) \($t.path)\(($t.line // $t.originalLine) as $l | if $l then ":\($l)" else "" end)\(if $t.isOutdated then " (outdated)" else "" end) last by \(who) at \(.createdAt): \(.body | first_line)";
  "PR \($pr.state)\(if $pr.isDraft then ", draft" else "" end), \($pr.mergeable), head \($pr.headRefOid[0:8]), as \($me)",
  (if $me == $project_owner then "warning: signed in as the owner: the last section lists the comments under this login; one you did not write is the owner'"'"'s or another session'"'"'s and waits for you, and one above may have lost its `new` mark to it" else empty end),
  ( [ {v: $checks.totalCount, what: "checks"},
      {v: $pr.reviewThreads.totalCount, what: "review threads"},
      {v: $pr.comments.totalCount, what: "top-level comments"},
      {v: $pr.reviews.totalCount, what: "reviews"} ]
    | .[] | select(.v > 100) | "warning: \(.v) \(.what); only the last 100 are read" ),
  "== checks on the head",
  (if ($checks.nodes | length) == 0 then (if $pr.mergeable == "CONFLICTING" then "none: GitHub starts none while the PR conflicts with its base; merge the base in"
     else "none reported; after a push, look again in a minute. If there are still none, say so in the PR" end)
   else $checks.nodes[]
     | if .__typename == "CheckRun" then "\(.conclusion // .status) \(.name) \(.detailsUrl // "")"
       else "\(.state) \(.context) \(.targetUrl // "")" end end),
  "== unresolved review threads whose newest comment is not yours",
  ($threads[] | select((.thread.isResolved | not) and who != $me) | thread_line(false)),
  "== top-level comments and review bodies by others (new = after your last top-level comment)",
  ($top | sort_by(.seen) | .[] | select(.who != $me)
     | "\(if .who == "github-actions" and (.body[:200] | test("claude review"; "i") | not) then "report " elif .seen > $mine_top then "new    " else "       " end)\(.seen) \(.who): \(.body | first_line)"),
  "== resolved review threads whose newest comment is not yours (new = after your last comment anywhere)",
  ($threads[] | select(.thread.isResolved and who != $me) | thread_line(true)),
  (if $me == $project_owner then
     "== comments under your login, which is the owner'"'"'s too (did you write each one?)",
     ([($top[] | select(.who == $me) | {at, where: "top-level", body}),
       ($pr.reviewThreads.nodes[] | . as $t | .latest.nodes[] | select(who == $me)
          | {at: .createdAt, where: "\($t.first.nodes[0].databaseId) \($t.path)", body})]
      | sort_by(.at)[] | "\(.at) \(.where): \(.body | first_line)")
   else empty end)
' <<<"$pr"
