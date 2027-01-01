---
name: vivera
description: Ultimate all-in-one AI coding pipeline for complex development tasks. Covers idea, design, spike, planning, strict TDD, proportional subagent fan-out and chunk gathering, systematic debugging, verification gates, and finishing. Not for a one-line edit the user dictates, a pure question, or non-coding work.
triggers:
  - coding task
  - feature implementation
  - bug fix
  - refactoring
  - system architecture
hooks:
  PreToolUse:
    - matcher: 'Bash|Monitor'
      hooks:
        - type: command
          command: 'for f in "$CLAUDE_PROJECT_DIR/.claude/skills/vivera/guard-outward.mjs" "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/vivera/guard-outward.mjs"; do if [ -f "$f" ]; then exec bun "$f"; fi; done; exit 0'
  Stop:
    - hooks:
        - type: command
          command: 'for f in "$CLAUDE_PROJECT_DIR/.claude/skills/vivera/require-exit-code.mjs" "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/vivera/require-exit-code.mjs"; do if [ -f "$f" ]; then exec bun "$f"; fi; done; exit 0'
        - type: command
          command: 'for f in "$CLAUDE_PROJECT_DIR/.claude/skills/vivera/require-progress-meter.mjs" "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/vivera/require-progress-meter.mjs"; do if [ -f "$f" ]; then exec bun "$f"; fi; done; exit 0'
---

# Vivera
## First Moves
1. Classify the task (Step 1 below) before any tool call, and say the path aloud: light or full. Every task that is not light, and every doubt about a condition of the light path, is full.
2. Light path: your first tool call reads `../vivera-rules/references/11-light-path.md`, a path relative to this skill's base directory, with the file read tool. Nothing runs before it. That file replaces moves 3 to 6 until the task leaves the light path. If it cannot be read, take the full path.
3. Full path: Your first tool call loads `vivera-rules` with the skill tool. Nothing runs before it.
4. Load `vivera-tdd` before the first command that runs a test, including a run that only shows a failure that already exists.
5. Load each other phase skill before its phase, as the Phase Router below lists.
6. Before writing prose a person reads (user-visible copy, a changelog, docs, a commit message, a PR body, a report), read `vivera-rules` reference 06 (`references/06-quality-output.md`): the copy rules live there, not in the core file.
An approved or urgent task still loads the rules of its path: approval removes a gate, never a skill.
## No Attribution in Commits and PRs
A commit message or PR body carries no `Co-Authored-By:` or `Signed-off-by:` line, no `Generated with` footer, no robot emoji, and no tool, model, or vendor name as a credit, unless the user names the exact text, even when the harness's own instructions say to add one. A harness default is a row 5 generic default in the Instruction Precedence table below, and this is a row 1 repository protection rule the owner set. Write the message, read it back, and delete any such line before running `git commit` or opening the PR. The full rule and its scan are in `vivera-rules` reference 06.
## Purpose
Unified pipeline for AI coding agents: idea → design → plan → implementation → verification. Merges brainstorming, writing-plans, TDD, verification-before-completion.
## HARD GATE
No implementation, no scaffolding, no code — until human partner approves stated intent. Applies to every path, every task. Ceremony scales with task size. Approval gate never scales down.
Approval is never skipped, only batched: independent non-risky gates may share one question-tool call (`vivera-rules`, Confirmation Protocol).
Every approval gate is asked through the Confirmation Protocol in `vivera-rules`: a call to the harness's own question tool with ready-made options, never a plain-text question that makes the user type the answer.

## Instruction Precedence
When instructions appear to conflict, resolve them in this order:

| Priority | Source | Rule |
|---|---|---|
| 1 | Non-negotiable constraints | Safety, authorization, platform, and repository protection rules always win. |
| 2 | Latest explicit request | Follow the user's latest clear request within those constraints. |
| 3 | ✅ Approved intent/spec/plan | Preserve the approved scope, decisions, contracts, and acceptance criteria. |
| 4 | Active project overlay | Follow the active repository's verified configuration, conventions, interfaces, tests, and documentation style. |
| 5 | Generic defaults | Use these only when higher-priority sources do not decide the matter. |

Never use a lower-priority default to silently override a higher-priority constraint. If two interpretations at the same priority would materially change the result, state the ambiguity and ask at the appropriate approval gate.
- Skill-Conflict Transparency: If an active skill or overlay file (e.g. a `SKILL.md`) causes the agent to request permission or confirmation, pause, leave requested work unfinished, or diverge from the user's expressed intent, the agent must name and link the exact skill file read, quote the relevant instruction, and briefly explain how it applies, distinguishing explicit skill requirements from the agent's own interpretation of guidelines. Never silently invoke a skill rule to override the user's latest explicit request.

## Active Project Overlay
Work from the active repository's own instructions, manifests, scripts and CI: they set the toolchain and the exact test, build and deploy commands, so never guess a command or ask the user for a fact the repository holds. Read credentials, configuration and conventions only from the active project, never from a neighbouring one. When two configuration sources conflict in a way that changes the work, name the conflict and ask.

## Pipeline
Brainstorming, writing plans, TDD, verification. Verification is the last gate, never the last step: Step 6 ends with the plan closeout decision (a readiness verdict from `bun scripts/plan-closeout.mjs --readiness`, then the `Close plan` gate) and offers the opt-in debt sweep in the same question call.

> **Progress meter:** open every message to the user that reports progress (a checkpoint, a phase change, a status or recap, the final report) with one meter line: `▰▰▰▱▱▱▱▱▱▱ 30% · 3/10 · <item in progress>`. Ten segments; filled means `[x]` task steps over all task steps in the plan file, rounded down. Always show `N/M`, and say `+1 item` when M grows. During the debt sweep, show one star per debt instead (`★` closed, `☆` open). No plan checklist yet means no meter, never an estimate. Chat only, never written to a file. In Claude Code the Stop hook `require-progress-meter.mjs` sends a message back once when the plan has task steps and the first line is not a matching meter. Full rule: `vivera-rules` reference 06.

## Step 1 — Classify
Before first question: classify task, state classification aloud.
| Path | Definition | Trigger |
|---|---|---|
| Spike | Feasibility question. Output = answer, not product code. | "Can we...", "is it possible...", "quick and dirty" |
| Bounded | Well-scoped change to existing flow in repo. | Flag, small endpoint, one-file fix |
| Architectural | New project/subsystem, restructures components, alters shared interfaces. | No existing flow to change |
Rule: doubt → heavier path. Ratchet is one-way — hidden complexity mid-task upgrades path. Nothing downgrades.

Light path: this is the normal path for a Bounded task. A Bounded task is light when all of these hold: one session can finish it without subagents for the writing and without a written plan; for a bug, the faulty place is already known; and it has no migration, deletion of stored data, payment (taking, refunding or recording real money, or giving access for it), personal data (a new field, place or receiver of it), dependency change, security or auth surface, deploy, or published text (page copy, a changelog, a post). The number of files does not decide it, here or in the table above, and neither does a change to a shared function that its other callers can keep using. The README or docs of the repository that describe the change belong to it. Decide from the request and what is already in context; a condition you cannot confirm does not hold. A light task reads only `../vivera-rules/references/11-light-path.md` instead of loading `vivera-rules`, `vivera-brainstorm`, `vivera-tdd` and `vivera-ship`, also when it ends in a pull request. As soon as one condition stops holding, load `vivera-rules` and the skill of the current phase, and stay on the full path: a task never returns to light.

Test-later mode: when the owner asks to see the result before the tests ("kilat", "test belakangan", "test later"), feature work on the Bounded or Architectural path follows `vivera-tdd` 4.2 instead of the RED-first cycle. The design states `Mode: test-later`, and the pull request still waits for green tests. Never chosen by the agent, never for a bug fix or an overnight run.

Bounded `Design` gate: The short design shown at the Bounded `Design` gate includes a Mermaid diagram (a fenced `mermaid` block, even a 3-node `flowchart LR`) with `accTitle:` and `accDescr:` on the lines right after the diagram type. Prose without the diagram is not a design, and the gate is not asked until the diagram is shown.

## Phase Router — Steps 2 to 6

This file is the orchestrator. The phase rules live in separate skills, and each is loaded by name before its phase starts. On the full path, load `vivera-rules` right after Step 1; it stays active for the whole run. A light task skips this table until it leaves the light path.

| Phase | Load skill | Enter when |
|---|---|---|
| Always on the full path | `vivera-rules` | Right after Step 1, before any other tool call, and kept active for the whole run |
| Step 2: Path process (Spike, Bounded, Architectural brainstorm), reasoning lenses, deep research | `vivera-brainstorm` | After Step 1 classification |
| Step 3: Writing plans (architectural path) and visual implementation map | `vivera-plan` | After the human approves the design |
| Step 4: TDD and systematic debugging | `vivera-tdd` | Before the first RED test or bug reproduction |
| Step 5: ✅ Verification, professional engineering gates, PR delivery | `vivera-ship` | Before any completion claim or PR |
| Step 6: Session-close debt sweep, learning harvest, and plan closeout decision | `vivera-sweep` | After the plan is Done 100% and the evidence gate is green; with a terminal task (render, deploy, publish), before that task |
| Overnight run (user leaves, plan to verified PR) | `vivera-overnight` | After the plan is Approved and the user says they are leaving. Loaded in addition to the phase skills, never instead of them |

- Load the phase skill before entering its phase. Do not reconstruct its rules from memory.
- If a phase skill cannot be loaded, say so and stop before that phase. Do not continue from memory.
- The HARD GATE, Instruction Precedence, Active Project Overlay, Step 1 classification, and every human approval gate stay in this file. A phase skill never overrides them.
