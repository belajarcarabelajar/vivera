TinyFish is documented inside the master skill itself, in the
`Web Evidence & Retrieval` (TinyFish) section: the four-rung escalation ladder
(`search` → `fetch_content` → `run_web_automation` → `create_browser_session`),
the parameter sets that matter, the run-management and cost rules, and the
gotchas. It used to ship as a separate vendored skill (use-tinyfish,
deployed by a now-removed `install.sh` §6b); that split is retired because two
sources of truth had drifted, and the CLI-only copy never described the MCP
tools an agent actually calls. One master skill, one set of rules.

The skill installs through `skills/vivera/`, which is a set of symlinks into
the repo root rather than a copy. The master file stays single-sourced, and
`render-diagrams.sh` skips symlinked files so the same diagram is never rendered twice.

## Session metrics

`bun run metrics` (`scripts/session-metrics.mjs`) reports what the pipeline cost and how it behaved, read only from the Claude Code transcripts in `~/.claude/projects/<slug>` and from `pr.registry.json`. It counts main sessions, subagent runs by type, API calls, tokens, the API list-price equivalent in USD, first-call context, `AskUserQuestion` calls, Skill loads, merged PRs, and `Fixes:` trailers on `origin/main` (JSON key `escapes`). It also counts subagent report status per sprite role (the status word of each final report and how many reports carry the `Not read`, `IMPACT`, and `LEAST SURE` lines), hook blocks per PreToolUse hook (blocks, the agents that hit one, the same call made again, and for `graphify-search-nudge` the graph queries made after a block), and Stop-hook bounces per kind.

```bash
bun run metrics -- --since 2026-10-09 --until 2026-10-19 --json
```

A session is assigned to the `--since`/`--until` window (whole UTC days) by its first timestamp, and a message id that appears in two transcript files is counted once. In the same way, a resumed or copied transcript that repeats a hook block or a Stop-hook bounce counts it once. It prints counts only and never any transcript text, tool input, or tool result. A missing project dir exits 1, because an unread source is not an empty result. An archived transcript that is a symlink is counted too, and one that cannot be read is reported in a note and in `unreadableTranscripts`.

Many fixes carry no `Fixes:` trailer, so that count is too low. `bun run metrics:followup -- --since 2026-10-09 --until 2026-10-19` (`scripts/followup-fixes.mjs`) estimates it from git history instead: of the merged pull requests that changed code, how many had lines changed by a fix commit from a later pull request within 14 days.

The dollar figure prices each API call by its own model and cache TTL (5-minute cache writes at 1.25x the input price, 1-hour writes at 2x) from a dated price table, whose date is printed as `pricesAsOf`, and it is broken down per model. It is the API list-price equivalent of the same tokens, not the amount billed: a subscription is billed differently. Calls from a model without a price are left out of the figure and listed in the notes, so the figure is not zero for them, only incomplete.

The cost per merged PR (`perMergedPr.costUsd`) covers only the work it can trace. A main session is linked to a registry session when one of its own Bash commands or REPL scripts runs `pr-registry.mjs` with `claim --session <slug>`, `open <slug>`, `pr <slug>`, or `state <slug>`. The figure is the cost of the sessions linked to at least one PR merged in the window, their subagents included, divided by the distinct merged PRs linked to them, in any repository. `prCost` and two text rows show how far that reaches: the covered and all merged PRs in the registry, and the sessions that merged none with their cost. A slug held in a shell or script variable is not resolved, and a subagent whose main transcript was not read is in neither sum. When no PR is covered the figure is `n/a` (`null` in JSON), not zero. The other per-PR rows still divide everything in the window by the merged PRs of this repository. A registry entry may list more pull requests of its session in `extra_prs` (`[{ number, state, merged_at }]`), and each merged one counts as one more.

Three `target:` rows (JSON key `targets`) hold the cost per merged PR, the subagents per main session, and the startup-prefix share against a maximum chosen by judgment in `scripts/lib/pr-cost-target.mjs`. Each is `within`, `over`, or `unknown` (`n/a` in text); a cost that leaves unpriced calls out is `unknown` unless it is already over. They inform only: the exit code does not change.

## Scripts without a section of their own

The tree lists only some of `scripts/`, and later sections document most of the rest. These have no
section, so this table is where they are described. Each line comes from the script's own header
comment. Test files (`*.test.mjs`) sit next to the script they cover and are omitted.

| Script | What it does |
|---|---|
| `install-skill-links.mjs` | Links every skill in `skills/` into `~/.config/opencode/skills/`, the only place the OpenCode skill tool reads. Never overwrites a real file or a foreign symlink. `install.sh` links the phase skills too; this is the standalone way to re-run or verify just that. `bun run skills:link` applies, `bun run skills:check` exits 1 on a missing or stale link, `--dry-run` prints the actions. |
| `ci-targeted.mjs` | `bun run ci:targeted`, the default commit and PR gate. Selects checks from the files changed against `origin/main`: the import graph over `scripts/`, `validate` for skills and templates, the agents and snippets checks only when those change, `render-diagrams` only for diagram sources, and the copy rules and the file size check always. A test that reads all of `scripts/` declares it with the comment line `// ci-targeted: scans scripts/`, and every change under `scripts/` selects it. Root config and toolchain files (`package.json` unless only its `scripts` changed, `bun.lock`, installers) or an unrecognized path select the full `bun run ci`. `--rencana` (`--plan`) prints the chosen checks with their reasons; `--penuh` (`--full`) runs the full `bun run ci`. A selected eval that cannot run fails the gate; `--waive-eval "<reason>"` skips it and prints the reason. Each run on a clean tree leaves a receipt for its commit in the git directory. |
| `gate-cloud.mjs` | `bun run gate:cloud`, the same gate in a clean container through `ma-run`, for a pushed branch. It always passes the base and the tools the gate needs, checks the real commit messages on this machine afterwards, and writes the same receipt. |
| `frontmatter-strict.mjs` | Runs plan frontmatter through a strict YAML check. The runner's own parser is a lenient subset, so a plan can pass it and still not be valid YAML. |
| `validate-lib.mjs` | The pure, importable part of `validate-skill.mjs`, plus `renderMermaidBatch`, so unit tests can pin the checks. |
| `mermaid-batch.mjs` | Renders a list of `.mmd` files from stdin with a batch-and-bisect fallback, shared by `render-diagrams.sh` and `validate-skill.mjs`. |
| `puppeteer-browser.mjs` | Points `mmdc` at a system Chromium or Chrome on PATH when `~/.cache/puppeteer` is absent and `PUPPETEER_EXECUTABLE_PATH` is unset, shared by `render-diagrams.sh` and `validate-skill.mjs`. |
| `skill-corpus.mjs` | Holds the list of phase skills and `readSkillCorpus`, which reads the master skill and the phase skills together for the validators. |
| `vault-index-merge.mjs` | Joins the chunks into one `graph.json`. |

## Frozen surfaces

These surfaces keep their code and tests, but get no new features and no deploys until the first tagged release (the freeze lifts once a `v*` tag exists):

- The docs site under `apps/docs`.
- The Windows installer: `install.ps1` and `scripts/install/windows-*.ps1`.
- The container setup: `Dockerfile` and `.devcontainer`.
- The release tooling: `scripts/bootstrap.sh` and `scripts/release`.
