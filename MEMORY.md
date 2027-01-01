# MEMORY.md: Distilled Rules

> Domain knowledge handbook. Durable `WHEN → DO → NOT` rules distilled from the Step 6 Learning
> Harvest (`templates/session-learning-ledger-template.md`), split by topic into the files under `docs/memory/` below.
> Each rule passed both the Minimum-Signal NO-OP gate and the 30-Day Horizon test before landing here.
> Moving task state and transient errors do NOT belong here; they expire with the session.

---

## Task Group: vivera repo (vivera skill maintenance)

| Topic | File | Rules |
|---|---|---|
| Git and delivery | [docs/memory/git-and-delivery.md](docs/memory/git-and-delivery.md) | L8, L16, L17, L18, L19, L21, L22, L25, L28, L109, L120, L122, L133 |
| Gates and tests | [docs/memory/gates-and-tests.md](docs/memory/gates-and-tests.md) | L2, L11, L13, L23, L24, L30, L32, L36, L37, L39, L42, L45, L54, L56, L59, L73, L74, L75, L76, L79, L81, L84, L97, L100, L114, L118, L129, L130, L137, L140 |
| Evals and measurement | [docs/memory/evals-and-measurement.md](docs/memory/evals-and-measurement.md) | L108, L131, L132, L134, L135, L136, L138, L139, L144, L145 |
| Plans and approvals | [docs/memory/plans-and-approvals.md](docs/memory/plans-and-approvals.md) | L3, L20, L29, L35, L41, L43, L44, L46, L47, L53, L55, L60, L65, L95, L106, L110 |
| Subagents | [docs/memory/subagents.md](docs/memory/subagents.md) | L6, L38, L49, L50, L52, L63, L64, L69, L86, L96, L99, L102 |
| Tools and environment | [docs/memory/tools-and-environment.md](docs/memory/tools-and-environment.md) | L4, L5, L10, L12, L14, L15, L26, L27, L33, L34, L40, L48, L51, L57, L58, L61, L62, L66, L67, L77, L80, L82, L83, L85, L87, L88, L89, L91, L92, L93, L94, L98, L101, L103, L104, L107, L111, L112, L113, L121 |
| Other repositories | [docs/memory/other-repositories.md](docs/memory/other-repositories.md) | L68, L70, L71, L72 |
| REPL and harness | [docs/memory/repl-and-harness.md](docs/memory/repl-and-harness.md) | L124, L125, L126, L127, L128, L141, L142, L143 |

Find rule L<n>: find it in the Rules column and open that file.

Retired: L1, L7, L9, L31, L78, L90, L105, L115, L116, L117, L119, L123

- L1: the shell tool has a different name in each harness, so one fixed name is wrong.
- L7: `skills/vivera-rules/references/05-delegation.md` (Proportional Fan-Out) says the same.
- L9: `scripts/validate-skill.mjs` skips the checks whose machine-local config is missing and says so; it no longer fails.
- L31: `skills/vivera-rules/SKILL.md` (Confirmation Protocol, "Show, then ask") says the same.
- L78: `scripts/ultra-plan-runner.mjs` and `scripts/lib/plan-readiness.mjs` refuse a hook that names a missing test file.
- L90: `scripts/check-file-size.mjs --staged` refuses a commit that leaves a stale ceiling.
- L105: Claude Code turns the advisor off in January 2027, and the advisor rules left the skills on 2027-01-02 (`scripts/advisor-removed.test.mjs`).
- L115: the same removal as L105.
- L116: L140 says the same.
- L117: `scripts/ci-targeted.mjs` runs `docs-gen --check --scope all` for these changes, and a session needs that gate green to open its pull request.
- L119: L141 and L143 say the same, with the measured behaviour of a backslash corrected.
- L123: `skills/vivera-rules/references/10-confirmation-protocol.md` (Shape of a question) says the same.

Add a rule:

1. The next ID is one above the highest ID in `docs/memory/` or on the Retired line; IDs are never reused, retired IDs included.
2. Append the row to its topic file, in ID order.
3. Add the ID to that topic's row in the table above.
4. Run `bun test scripts/memory-index.test.mjs`.

Retire a rule when a script, hook or test now refuses the mistake, when what it speaks of is gone, or when another rule says the same:

1. Delete its row and its ID in the table above, and add the ID to the Retired line.
2. Add a reason line that names the check, the rule or the change. The same test refuses a missing reason and a citation of a retired rule.
3. The owner sees the list before the merge.
