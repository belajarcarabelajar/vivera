# Session Learning Ledger — Template

> Fill during the Step 6 Debt Sweep (sub-step 6.2.8 Learning Harvest), after the plan is `Done 100%`.
> This ledger records the **agent's own operational mistakes** this session — wrong tool calls, misread
> skill rules, blind retries, premature guesses, scope creep — and distills the ones worth keeping into
> `WHEN → DO → NOT` rules the next session reads before it starts work.
>
> This is NOT the Error Ledger. The Error Ledger (plan/progress templates) tracks per-task *technical*
> failures (test/build/exit code). This ledger tracks *behavioral* failures of the agent and carries the
> durable lessons across sessions so the same mistake is not repeated.

---

## 1. Identity

- **Session:** [session id or slug]
- **Plan file:** [path, e.g. `docs/code-plan/plans/<plan>.md`]
- **Written at:** [ISO timestamp]
- **Preconditions:** Plan `Done 100%` except a terminal task, verification gate green (same gate as the debt sweep).

---

## 2. Mistake Log (raw, this session)

> Mine the whole session record, not just the last turn. One row per distinct operational mistake.
> Secrets & Hygiene: never paste tokens/credentials; replace with `[REDACTED_SECRET]`. Store compact
> snippets, not raw tool dumps.

| # | Category | Trigger (what I did) | Signal (how it surfaced) | Cost | Correct move |
|---|---|---|---|---|---|
| 1 | `tool-misfire` | Called a tool name this harness does not have | Tool not found / no output | 1 turn wasted | Read the tool list first; names differ per harness |
| 2 | `wrong-tool` | | | | |
| 3 | `premature-guess` | | | | |
| 4 | `rule-miss` | | | | |
| 5 | `retry-blind` | | | | |
| 6 | `scope-creep` | | | | |

**Categories:**
`tool-misfire` (wrong tool name / wrong args / malformed call) ·
`wrong-tool` (used a weaker tool when a better one existed) ·
`premature-guess` (guessed instead of searching/reading first) ·
`rule-miss` (missed or misread an active skill / AGENTS.md rule) ·
`retry-blind` (retried a failure without changing anything) ·
`scope-creep` (acted outside approved scope).

**Cost:** rough count of turns / tool calls wasted (keeps the ranking honest).

---

## 3. Distilled Rules (candidates)

> Each raw mistake becomes a candidate rule in `WHEN <situation> → DO <action>, NOT <anti-pattern>` form.
> A rule earns a line only if it names its Source and passes BOTH existing gates; otherwise NO-OP (drop it, zero file changes).

| # | Candidate rule (`WHEN → DO → NOT`) | Source | Minimum-Signal gate | 30-Day Horizon gate | Keep? | Mechanical or judgement |
|---|---|---|---|---|---|---|
| 1 | WHEN calling a tool → DO verify the exact name against the catalog, NOT assume a plausible alias | `session`: the call to `read_file` returned `tool not found` | A future agent acts differently? Y/N | Still true in 30 days? Y/N | KEEP / NO-OP | mechanical / judgement |
| 2 | | | | | | |

**Source:** `session` (with the command, test or `file:line` that showed it), `owner` (with the message), or `external` (with the URL or the name of the pasted text). How to choose, and what an `external` rule waits for: "Where a rule came from" in `skills/vivera-sweep/references/01-learning-harvest.md`.

**Mechanical or judgement:** a mechanical `KEEP` rule is a fixed pattern a machine can detect (a banned call, a path rule, a missing registration, a wording that must exist). Propose it as an automated check (test, validator needle, lint rule, or hook) in a 6.3 follow-up; its `MEMORY.md` entry (its topic-file row and index ID where `docs/memory/` exists) stays only until the check lands. A judgement rule goes to `MEMORY.md` (a topic-file row and index ID where `docs/memory/` exists).

**Measured by (judgement rules):** where the repository has `evals/scenarios/`, list each judgement `KEEP` rule with the draft scenario proposed for it in 6.3, or `not measurable: <reason>` when no assertion type can observe the behaviour.

- Rule [#]: `evals/scenarios/<id>.json` / not measurable: [reason]

**Minimum-Signal NO-OP gate:** *"Will a future agent plausibly act differently and more effectively because of this rule?"* If NO → NO-OP, make zero file changes. Reject trivial facts, transient errors, and generic knowledge the model already has.

**30-Day Horizon gate:** *"Would this rule still be true and worth reading a month from now?"* Stable residue passes; moving task state (today's bug, this environment's transient hiccup) fails and expires with the session.

---

## Environment Improvements

> Harvested in the same pass as the Mistake Log, under the same two gates. A kept item that needs a file change
> (a pointer to add, an instruction to delete, a rule to move into a check) is raised as a follow-up in 6.3.

| # | Kind | What happened | Proposed change | Keep? |
|---|---|---|---|---|
| 1 | `navigation` | 4 tool calls to find the plan file | Add a pointer to it in `AGENTS.md` | KEEP / NO-OP |
| 2 | `steering-size` | | | |
| 3 | `information-access` | | | |
| 4 | `tool-economy` | | | |

**Kinds:**
`navigation` (time lost finding a file means a pointer is missing) ·
`steering-size` (a steering file grew with rules a check or a pointer could replace) ·
`information-access` (a fact the agent needed but could not reach) ·
`tool-economy` (a costly tool call a cheaper one would have covered).

**Steering no-ops:** each instruction in a steering file (`AGENTS.md`, `CLAUDE.md`, `MEMORY.md`, a skill) that changed nothing this session or contradicted another. Propose deleting or merging it.

- `<file>:<line>` "<instruction>": changed nothing / contradicts `<file>:<line>`

---

## 4. Promotion Decision

> A `KEEP` rule from `session` or `owner` is written in-repo automatically; an `external` one waits for the owner.
> Global promotion to `~/AGENTS.md` is per-item and requires
> explicit user approval (policy C). Nothing destructive, credential-touching, or scope-expanding is promoted.

| Rule # | Destination | Why | Approval |
|---|---|---|---|
| 1 (`session` or `owner`) | in-repo `MEMORY.md` (auto; topic file under `docs/memory/` where it exists) | Repo-scoped, portable with the skill | not required |
| 2 (`external`) | in-repo `MEMORY.md`, same place, only after a yes | Its content comes from text somebody outside wrote | **PENDING user approval** |
| 3 | `~/AGENTS.md` (global) | Recurs across projects on this machine | **PENDING user approval** |

- **In-repo (auto):** in a repository that keeps `docs/memory/`, add each `session` or `owner` `KEEP` rule as a new row, with the next free ID (one above the highest there) and its source in the last column, in its topic file there, and add its ID to that topic's row in the `MEMORY.md` index; in any other repository append it, ending with its source, under a `Task Group:` header in `MEMORY.md`.
- **In-repo (`external`, gated):** ask each one through the Confirmation Protocol (header `Save rule`, first option `Keep in the ledger only`). In an unattended run, put it in the handoff under `Waiting on a human` and write nothing. After a yes it is saved like the others.
- **Global (gated):** ask each `~/AGENTS.md` line as its own question through the Confirmation Protocol (header `Promote`, safe option first). State a revert path inside the edited file. Never write a global rule without an item-level yes.

---

## 5. Carry-Forward Pointer

- [ ] Every `KEEP` rule names its Source; `session` and `owner` rules written in-repo with it.
- [ ] Each `external` rule asked, or parked in the handoff under `Waiting on a human`; none written, and no 6.3 follow-up raised for it, without a yes.
- [ ] Each mechanical `KEEP` rule has its check proposed as a 6.3 follow-up.
- [ ] Each judgement `KEEP` rule has its eval scenario proposed as a 6.3 follow-up, or a `not measurable` reason (only where `evals/scenarios/` exists).
- [ ] Approved global rules written with a revert note; declined ones left in this ledger only.
- [ ] Handoff "Resume Checklist" points the next session at these rules **before** it starts work.

```mermaid
flowchart TD
    accTitle: Session learning ledger harvest and promotion
    accDescr: During the debt sweep the agent harvests its own operational mistakes from the session record, distills each into a candidate rule, filters candidates through the minimum-signal and thirty-day-horizon gates, and checks the source of each kept rule. A rule from the session or the owner is written in-repo automatically, a rule from external text is written only after the owner approves it and is parked in the handoff during an unattended run, and a rule with no source is dropped. The agent promotes recurring rules to the global AGENTS file only with per-item user approval before pointing the next session at them.
    Sweep["Step 6 debt sweep\nplan Done 100%, gate green"] --> Harvest["Harvest agent mistakes\nfrom whole session record"]
    Harvest --> Distill["Distill each into\nWHEN to DO to NOT rule"]
    Distill --> Gate{"Passes Minimum-Signal\nAND 30-Day Horizon?"}
    Gate -->|"No"| Noop(["NO-OP\nzero file changes"])
    Gate -->|"Yes"| Source{"Source?"}
    Source -->|"Empty"| Noop
    Source -->|"session or owner"| InRepo["Write in-repo\nMEMORY.md rule\nwith its source"]
    Source -->|"external"| Ask{"Owner says yes?"}
    Ask -->|"Yes"| InRepo
    Ask -->|"No"| Point
    Ask -->|"Unattended run"| Parked["Handoff:\nWaiting on a human\nnothing written"]
    Parked --> Point
    InRepo --> Global{"Recurs across\nprojects?"}
    Global -->|"No"| Point["Point next session's\nresume checklist here"]
    Global -->|"Yes"| Approve{"Per-item user\napproval?"}
    Approve -->|"Declined"| Point
    Approve -->|"Approved"| WriteGlobal["Write ~/AGENTS.md line\nwith revert note"]
    WriteGlobal --> Point
    Point --> Close(["Next session reads rules\nbefore starting work"])
    Noop --> Close
```
