# Session-Close Debt Sweep & Follow-Up Injection — Template

> Use after the approved plan is `Done 100%` and the verification gate is green. A terminal task (marked `(terminal)`: render, deploy, publish) is the exception: it stays open, and runs once after the selected follow-ups land (`vivera-sweep` reference 06). The output is one multi-select question in the `Close plan` call, not a report. At most 3 items; the sweep is opt-in.

---

## 1. Preconditions

| Check | Evidence | Status |
|---|---|---|
| Plan tasks all `Done 100%` (or `Blocked`/`DEFERRED` with a reason), except a terminal task | Task checklist in `docs/code-plan/plans/<plan>.md` | Pending |
| Verification gate green (fresh command, exit 0, 0 failures/errors/warnings) | `[Command] → [Exit 0] → [Log] → [Verdict]` | Pending |
| Final diff audited, temp files purged, git hygiene done | `git status`, `git diff` | Pending |
| Blocked items excluded from candidates, each with its unblock condition | Error Ledger | Pending |

## 2. Harvested Debt Candidates

| # | Source | Candidate (outcome + path + finish line) | Class | Est. |
|---|---|---|---|---|
| 1 | `defer:` shortcut ceiling hit | | `NOW` / `LATER` | S / M / L |
| 2 | Review finding (`[P1]`) | | | |
| 3 | Pre-existing lint/type warning | | | |
| 4 | Sibling caller left inconsistent | | | |
| 5 | Missing test layer on changed surface | | | |
| 6 | Missing docs / changelog / runbook entry | | | |
| 7 | TODO/FIXME/`.skip`/`ts-ignore`/dead code seen in diff | | | |
| 8 | Flaky test or unmeasured perf/security risk | | | |
| 9 | Verification gap (partial or unrunnable evidence) | | | |
| 10 | Other | | | |

`NOW` = closes fully inside this session, no new approval, no destructive action, no external dependency.
`LATER` = needs a new plan, an external dependency, or a genuine scope decision. Goes to the plan file's backlog section with a `defer: <ceiling>, <upgrade-trigger>` marker.

## 3. Ranked Follow-Up Set (at most 3, one question)

Rank by `leftover risk x blast radius x cheapness to close`. Everything below the cap goes to section 6, not to another question batch.

1. `[short label]` — one line naming the file/surface touched and the check that proves it closed. (recommended)
2. `[short label]` — ...
3. `[short label]` — ...

In the list above and the checklist below, the description of the recommended option starts with `Why: <ranking factor>`, then the one line shown.

Banned from the batch: destructive, externally visible, credential-touching, or scope-expanding items (ask each on its own through the Confirmation Protocol, safe option first); already-completed items; cosmetic preferences with no code outcome.

## 4. The Question (single batched multi-select call)

Present through the harness's structured question mechanism (the tool table is in the Confirmation Protocol) as one question-tool call placed after the final recap. Cap: multi-select questions of at most 4 options each, at most 4 questions per call, and the last option of the last group is `Nothing, close session`. If the runtime has no question tool, render the checkbox list below as the Confirmation Protocol fallback (the gate stays closed) and say plainly that the widget is missing.

The description of the recommended option begins with `Why:` and the ranking factor that put it first, then the usual one line naming the surface and the finish line.

- [ ] **`<option label>`** — `<one line: surface touched + finish line>` (recommended)
- [ ] **`<option label>`** — `<one line>`
- [ ] **`<option label>`** — `<one line>`
- [ ] `Nothing, close session`: keep these in the backlog with their `defer:` markers

Never ask one call per item. Never re-ask a declined item in the same session.

## 5. Execution Record (selected items)

| Item | Plan task id | Acceptance criterion | Verify command | Evidence | Status |
|---|---|---|---|---|---|
| | `F1` | | | | `IN PROGRESS` / `DONE` / `DEFERRED` |

Selected follow-ups run the full pipeline: chunk, subagent fan-out, TDD for behavior changes, fresh verification, parent diff audit, conventional commit. Plan status returns to `In Progress` for the duration; whether it becomes `Complete` is decided in section 7.

### Second Sweep Pass

Did executing a selected item create new debt in the surface it touched? List new candidates and write each one to the plan's backlog section with a `defer:` line, then sync as in section 6; the user is not asked again. Fix only breakage the follow-up itself caused. End with the stop line: `Sweep closed · <stars> · <N> closed · <M> deferred · re-pass: <K> → backlog`.

## 6. Deferred Backlog (`LATER`)

Rows are written into the plan file's backlog section (implementation-plan template section 8), the only backlog record, then `bun scripts/plan-sync.mjs <plan.md>` and `bun scripts/plan-issue-sync.mjs --check <plan.md>` must both exit 0. The table below is this record's copy.

| Item | Why deferred | `defer: <ceiling>, <upgrade-trigger>` |
|---|---|---|
| | | |

## 7. Plan Closeout Decision

Mandatory: readiness runs before the follow-ups call, the question rides in that call (with a terminal task, readiness and the question come after that task, in their own call), and the answer is applied after the follow-ups are executed or declined, including `Nothing, close session` (`vivera-sweep`, 6.5.5).

| Field | Value |
|---|---|
| Tick command | `bun scripts/plan-closeout.mjs --readiness <plan.md> --evidence readiness.log; bun scripts/plan-mark-done.mjs <plan.md> --from readiness.log` |
| Readiness command | `bun scripts/plan-closeout.mjs --readiness <plan.md>` |
| Verdict and exit code | `READY` 0 / `NOT-READY` 1 / `NEEDS-HUMAN` 3 |
| Open items | Each `OPEN`, `UNREAD` and `UNPROVEN` task, each open `NOW` backlog row, each open task step box (`open step boxes: N`), and each other open box (`other open boxes: M`) |
| Question asked | `Close plan`, in the same call as `Follow-ups` (with a terminal task, its own call after that task): Mark Complete (Recommended only on `READY`), Keep it open (first and recommended otherwise); applied after the selected follow-ups land, and Mark Complete only if a re-run of readiness is still `READY` |
| Answer | `Mark Complete` / `Keep it open` / dismissed / parked in the handoff (unattended run) |
| Evidence | Readiness output recorded in the plan; `plan-publish.mjs` and `plan-issue-sync.mjs` exit codes when completed |
| Resulting status | `Complete`, or unchanged with a `## Closeout status` section (verdict, what remains, the trigger that reopens the question; `pending` when dismissed or parked) |

```mermaid
flowchart TD
    accTitle: Debt sweep cycle for a finished plan
    accDescr: Harvest debt candidates, classify and rank them, inject one question-tool call of multi-select groups together with the Close plan question (with a terminal task, Close plan is its own call after that task), execute the selected items through the full pipeline, then re-sweep once and write any new debt they created to the backlog. The readiness verdict then drives the Close plan gate, which marks the plan Complete or records a closeout status section.
    Gate["Plan Done 100%\nverification green"] --> Harvest["Harvest candidates from\nshortcuts, reviews, TODOs,\nmissing tests/docs, gaps"]
    Harvest --> Rank["Classify NOW/LATER\nrank by risk x blast radius x cost\nat most 3"]
    Rank --> First["Readiness verdict\nshown in the chat"]
    First --> Ask["One call: multi-select groups\nplus the Close plan question\n(terminal task: Close plan after it)"]
    Ask -->|"User selects"| Reopen["Re-open plan to In Progress\nadd follow-up tasks"]
    Ask -->|"User declines"| Backlog["Write LATER items to backlog\nwith defer markers"]
    Reopen --> Exec["Chunk, fan out subagents,\nTDD, verify, diff audit, commit"]
    Exec --> Check{"New debt created?"}
    Check -->|"Yes"| Backlog
    Check -->|"Follow-up broke something"| Fix["Fix the breakage now"]
    Fix --> Ready
    Check -->|"No"| Ready["Re-run readiness\nafter follow-ups land"]
    Backlog --> Ready
    Ready --> Gate2{"Apply the Close plan answer:\nMark Complete and still READY?"}
    Gate2 -->|"Yes"| Close(["Zero-debt session"])
    Gate2 -->|"No or Keep it open"| Status["Closeout status section"]
    Status --> Close
```
