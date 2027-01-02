### Why a PR and not a commit
Three failure modes appear the moment more than one session touches one repository, and none of them raises an error at the git level, because each individual command is valid:

| Failure | What actually happens | Where it is prevented |
|---|---|---|
| Two sessions on one branch | The second push fast-forwards or is rejected; the agent reaches for `--force` and the first session's PR now carries the second session's commits | Derived branch names, refused at claim time |
| Two sessions in one worktree | Creating the worktree fails, or the second session works inside the first session's checkout and both diffs become garbage | Derived worktree paths, refused at claim time and at load time |
| Merging in finish order | A session that depends on another lands first, then conflicts with the rest of the batch | Topological merge order from a recorded `depends_on` graph |

So the naming is computed rather than chosen, and the order is computed rather than remembered.

**The delivery path**, one command per step:
1. `bun run plan:check <plan.md>` (runner validation)
2. `bun run plan:sync <plan.md>` at `Approved`
3. `bun scripts/pr-registry.mjs claim --plan <plan-id> --session <s> --worktree --request-file <f>`
4. `bun run gate:cloud` on the pushed commit, or `bun run ci:targeted` where the host runs heavy work locally; either writes the gate receipt step 5 reads
5. `bun scripts/pr-registry.mjs state <s> verified`
6. `bun scripts/pr-registry.mjs open <s> --title "<t>" --body-file <f> --review correct@<sha>` (pushes the branch first)
7. `bun scripts/plan-closeout.mjs --readiness <plan.md>`
8. `bun run plan:sync <plan.md>` at `Complete`
9. `gh pr merge <N> --merge --match-head-commit <sha>`, only on the owner's go; the global `outward-guard` hook blocks it until then, so run it as `OUTWARD_OK='<owner's words>' gh pr merge ...`
10. `bun scripts/pr-registry.mjs reconcile`

Between steps 6 and 7 the owner may type `/steward` to have a watch handle failing checks, conflicts, and review comments on the open PR, from a session in the PR's worktree and in a permission mode other than bypass (Shift+Tab to auto): `/steward` refuses `bypassPermissions`, which is this machine's default. An agent cannot start it, and `/ship` is not used here because it opens its own PR outside the registry and the template. The watch follows `.claude/skills/steward/SKILL.md`, which reruns the skipped git-hook gates before each push and never merges. After the watch ends, run step 4 again on the final head before step 9, because the watch pushed commits no local gate verified.

### 5.1 Isolation, before any subagent is dispatched
```bash
# One claim per session. It derives the branch and worktree path, then runs
# git worktree prune, git fetch origin <base>, and wt-new, which creates the
# worktree under VIVERA_WORKTREE_ROOT on the external disk.
bun scripts/pr-registry.mjs claim --plan <plan-id> --session <session-slug> --worktree \
  --request-file <f> [--repo <repo-root>] [--depends-on <slug>,<slug>]
```

- The claim creates the worktree through `wt-new` on the external disk (`<VIVERA_WORKTREE_ROOT>/<repo>-wt/<session>`); `wt-new` refuses an unmounted disk, links `node_modules` from the main checkout, and locks the worktree. On the owner's machine the `<repo>-wt` folders live in an ext4 image on that disk, bind-mounted at the same paths, so no worktree path changed (measured 2026-11-15: a cold `git status` took 30-43 s on NTFS and under 1 s in the image). `wt-new` mounts the image itself through `wt-image ensure`. A worktree folder that holds only `IMAGE-BELUM-TERMOUNT.txt` means the image is not mounted, so run `wt-image mount`; run `wt-image umount` before ejecting the disk. Agents never hand-type `git worktree add`: a hand-typed path lands beside the repository on the internal disk. With `VIVERA_WORKTREE_ROOT` unset the claim prints no command to copy; mount the disk, set the variable, and claim with `--worktree`.

- The branch is exactly `<plan-id>/<session-slug>`, and carries **no tool, vendor, or workflow prefix**. A branch name is permanent, public history, so a prefix is an authorship claim nobody can redact (the attribution-footer defect, see the copy rule); the plan id already dates and describes the work. Slots claimed with the old `ai/` prefix keep it.
- The claim is **idempotent**. A retried claim after a crashed session returns the same slot instead of allocating a second one, because the names are a pure function of the two inputs; `--request-file` keeps the user's own words (a file outside the worktree, deleted after the claim) until the session ends, a second claim adds a later request, and a request after the merge is a new session; `--worktree` skips a worktree already on the branch, and a failed git step exits 1 with git's stderr.
- `--depends-on` is only accepted for sessions that already hold a slot. An unclaimable dependency would make the merge order unprovable, so it is refused at claim time rather than discovered at merge time.
- Every subagent's working directory is that worktree. Nothing is dispatched before it exists.
- The parent dispatches with the worktree path in the contract, so a subagent cannot resolve a relative path against the main checkout.

### 5.2 The session state machine
`pr-registry.mjs` holds the session state, and the states exist to make two specific mistakes impossible:

```
isolated → active → verified → open → merged
                                    ↘ closed
```

| State | Meaning | How it is reached |
|---|---|---|
| `isolated` | Branch and worktree exist, nothing written | `claim` |
| `active` | Subagents are writing inside the worktree | `state <s> active` |
| `verified` | Local evidence is green, parent diff audit passed, and the plan task steps this session finished are ticked | `state <s> verified`; refused when no task step was ticked since `claim` (counted from origin/main at claim), so the plan and the progress meter follow the work. A session that owns no task step (a hotfix, a closeout) passes with `--no-step-ticks "<reason>"`, recorded in the slot. In a repository whose gate writes receipts it is also refused without a green receipt for the tip of the session branch, and `open` asks again, so a review fix needs a new gate run; `--gate-waiver "<reason>"` is for a gate that cannot run, never for a red one, and is recorded too. `merged` repeats the check as a warning |
| `open` | The PR exists on the remote | `open <s> --title "<t>" --body-file <f>` (a hand-opened PR: `pr <s> --number <N>`) |
| `merged` | The PR reached the base branch | `reconcile` or `state <s> merged`; both record it and print the close-out verdict as a warning, never a refusal |
| `closed` | The PR was closed without merging (superseded, abandoned, or its change landed by another path) | `reconcile`, or `state <s> closed` |

- **A PR number cannot be recorded before `verified`.** `setPr` throws otherwise. Recording a PR implies the work is finished and checked, so `isolated → open` would skip the gate that makes a merge safe.
- **Only an `open` session can merge**, and only if it has a PR number. A green local run is not a mergeable session; a mergeable session is a green local run *and* a PR.
- **`state <s> merged` reports the close-out; it does not gate it.** It reads the plan file and the `plan.issues.json` record, prints a `warning:` per gap (plan not `Complete`, issue not closed or not re-synced), and records the merge: GitHub already merged it, so a refusal would only leave the registry wrong. `claim` records the session's repository (absolute path), and `state merged` reads the plan from `--repo` when given, else from that recorded repository, else from this repository, so a session of another repository is checked against its own plan. Each gap names its fix. The plan flips to `Complete` at the `Close plan` gate (6.5.5), before the merge, so this warning means a closing step was skipped. A missing plan file, a missing `plan.issues.json`, or a plan with no issue record is reported as skipped, not as a pass; a missing plan file for a session with no recorded repository is a `warning:` that names `--repo`. The check reads the last sync's record, not live GitHub.
- **`reconcile` records what GitHub says.** For each unfinished session with a PR it reads `gh pr view` and records `merged` or `closed` with GitHub's timestamp, and prints under each `merged` line the same close-out verdict as `state merged`, ending with `due: bun scripts/plan-close-loop.mjs --due` when the plan has gaps; a head-branch mismatch, an underivable repository, or a failed read is skipped by name (exit 1). PR-less sessions older than `--stale-days` (default 7) are listed; `--close-stale` closes them. `--dry-run` writes nothing.
- **`merged` and `closed` are terminal.** Reverting or redoing a session is a new session with a new branch, never a state edit. Letting the registry file "un-merge" would hide a revert from the merge order.
- **A `closed` session is finished but did not move the base.** Unlike `merged` it is not a reason to update the branch, so `surface` never lists it as landed; unlike an unmerged `open` session it satisfies a dependency, so `order` does not make a dependent wait on a PR that will never land.
- **Recording a PR moves `verified → open` automatically.** A PR that exists while the session is still `isolated` is a state contradiction, so the tool refuses to represent it.

### 5.3 Opening the PR
Follow `templates/pull-request-template.md` for the body.

- **Write the body to a file, post with `--body-file`.** Multi-line markdown in `--body` breaks on newlines, backticks, quoting, and checkbox markers.
- **The body is in the codebase's language, not the language the request arrived in** (see Artifact Language Follows the Codebase). A translated PR body breaks `grep` for the next reviewer.
- **No em dash anywhere in the body, the commit messages, or user-visible strings in the diff** (see the copy rule). This scan blocks the PR, not just the session.
- **No attribution footer, watermark, badge, or co-author line** (see the copy rule for the full statement and the measured case). An unrequested credit line is a defect even when it names the right tool, because it sets a house style nobody agreed to, and the tool it names is frequently wrong. Append one only when the user names the exact text.
- **The body carries before and after evidence and the door call.** The failing run or screenshot from before the change sits next to the passing one after it, and the risk table says whether the change is a one-way door (hard to undo once merged) or a two-way door (a revert undoes it).
- Title is imperative and names the outcome, not the mechanism. `fix: null deref in retry loop`, not `update retry code`.
- **A fix for code already on the base branch names its origin.** The fix commit carries a `Fixes: #<PR>` trailer naming the PR that introduced the defect, when that PR is known. `bun run metrics` counts these trailers on `origin/main`, so a missing trailer hides one from the count; `bun run metrics:followup` estimates the same defects from git history.
- Draft (`--draft`) when the session is genuinely incomplete. A draft is not a smaller completion claim; it is an honest one. Never leave a session draft when its evidence is green, because a draft that nobody un-drafts is a session that silently never lands.
- Open and record in one step with `open` (below): it refuses unless the session is `verified`, pushes the branch, runs `gh pr create`, and records the number. A PR that exists but is not in the registry is invisible to the merge order, which means it never gets merged.
- **`open` records who reviewed.** It needs `--review correct@<sha>` (the verdict of an independent reviewer and the commit it read) or `--self-review "<reason>"`, and writes that line under `## Review record` in the body. Commits added after the reviewed one are counted in the line. A self-review is honest for a small change; it is never written as a review. Above 50 changed code lines (tests, docs, and data left out) `open` refuses it: dispatch an independent reviewer. `--owner-waiver "<their words>"` lets one through only when the owner said to skip the review, and the quote goes into the body; the agent never writes that quote itself.
- **`open` refuses a body without a complete Request check.** Under `## Request check`, a table with the columns item, evidence, result has one row for each name, value, path, and limit the request states literally. An empty evidence or result cell, or evidence that only says `-`, `n/a`, `todo`, `tbd`, or `pending`, is refused by the name of its item. When the table does not apply, `--no-request-check "<reason>"` writes the reason under `## Review record`.
- **`open` refuses a body without Open risks.** Under `## Open risks` stands the word none, or a list or table in which every risk, and every point that was not verified, has an owner or a next step: `- <risk>. Owner: <who>`, `- <risk>. Next step: <what>`, or a table with an `Owner` or `Next step` column. `-`, `n/a`, `todo`, `tbd`, `pending`, `none`, or `unknown` there counts as empty. The same `--no-request-check` covers this section.
- **Size.** `open` refuses more than 400 changed code lines (tests, docs, data, and config left out, a pure move counts 0), also after an independent review. Split into sessions that merge in turn with `--depends-on`: a part built on an unmerged one counts the lines of both, so open it after the earlier part is merged and fetched. `--size-waiver "<their words>"` lets one through only when the owner said to keep it whole, and the quote goes into the body; the agent never writes that quote itself. `--owner-waiver` covers the review only, never the size. An unattended run without such a waiver from the entry gate parks the pull request under `Waiting on a human`.
- **A second PR of the same session is an extra.** `open <s> --branch <head-branch> ...` takes another local branch through the same gate, review, and push steps and records it under `extra_prs`; a gate that cannot run needs its own `--gate-waiver "<reason>"`, which goes into the body. For a hand-opened one: `pr <s> --number <N> --extra --branch <head-branch>`. Both need a session with a main PR that is `verified`, `open`, or `merged`, and a branch no other session owns. `reconcile` records when an extra merges or closes, and never moves the session or its worktree for it.
- **Run `gh auth status` once at session start, not at PR time.** A missing token found after twenty commits costs far more than one found before the first.

```bash
bun scripts/pr-registry.mjs open <session> \
  --title "<imperative title>" \
  --body-file <path-to-pr-body.md> \
  --review correct@<sha> [--draft]   # or --self-review "<reason>"
```

### 5.4 Reviewing a PR
Use `templates/pr-review-template.md` for the report. Two things make it deterministic rather than a matter of reviewer taste:

**Every input is fetched and recorded before any judgement.** Metadata, diff, commits, existing review comments, prior verdicts, and CI status. A row marked "not consulted" with a reason is honest; a row left blank is indistinguishable from a row that was checked and found clean, and it reads as the latter.

**Remote CI status is reported, never adopted.** Checks run locally by policy, so a green remote run is the author's evidence about a commit, not this reviewer's evidence; adopting it is the same error as pushing to trigger someone else's runner.

**Line anchoring is part of the finding, not formatting.** A comment anchored to a line the PR did not touch either fails to post or degrades into a general remark that looks specific. Every finding names a changed line and the correct side.

**The verdict is binary and derived.** `not correct` if and only if there is at least one blocking (`P0`/`P1`) finding. No third state, no "looks good overall". A verdict names the specific checkable condition that would change it, because "after the author addresses comments" is not a condition.

**The fix-and-re-review loop is bounded.** A `not correct` verdict starts a loop of author fix and re-review: 3 rounds by default, up to 5 only while an open `P0`/`P1` concerns security, auth, data loss, or concurrency, or when the owner asks.

- **Round 2 onward reviews the delta.** The reviewer gets the ledger of prior ids (`fixed`, `disputed: <evidence>`, `declined`) and the diff since the last round, marks each prior id `resolved` or `still open: <reason>`, and raises new findings only on lines changed since the last round.
- **The author answers each finding with evidence, not agreement.** Fix with the smallest change, preferring to delete or narrow, or dispute with `file:line`, a test, or output. `P2` and `P3` may be declined in one line and listed under deferred debt. Agreeing just to end the loop is the defect this rule exists for.
- **If the review grew the diff, cut first.** Compare `git diff --shortstat <base>` at round 1 and now; growth beyond the fixed findings is scope creep, removed before the next round.
- **A stuck loop goes to the owner.** A finding still disputed after two exchanges, or a budget spent with a `P0`/`P1` open, stops the loop: both positions in two or three lines each, asked through the Confirmation Protocol (header `Review`). Budget end is not approval.
