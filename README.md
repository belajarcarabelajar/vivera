# Vivera: Ultimate All-in-One AI Coding Agent Pipeline

<p align="center">
  <img alt="Vivera, the project's mascot, in pixel art: a young woman with short brown hair, a yellow kerchief, and a green skirt with a striped hem stands in a vegetable field at sunrise and holds a freshly picked turnip. Turnips, strawberries, cabbages, cucumbers, and potatoes grow behind her." src="docs/images/vivera/farm.svg" width="100%">
  <br>
  <em>Vivera, a fictional name inspired by Elli from Harvest Moon: Back to Nature.</em>
</p>

A skill pipeline that guides AI coding agents through the whole software engineering lifecycle: **Idea -> Design -> Plan -> Human Approval Gate -> TDD -> Systematic Debugging -> Subagent Orchestration -> Verification -> Finishing -> Session-Close Debt Sweep**.

- **Four gated components.** Brainstorming → Writing Plans → TDD → Verification. Nothing is written before a human approves the design. Work with more than one task also gets a written plan, approved before it runs. A **Deep Research** path runs only when a decision depends on information the codebase does not contain. Larger work is split between subagents. A small, low-risk task takes a light path: one design, one approval, and no subagents for the writing.
- **One source of truth.** `VIVERA.md` keeps contextual invariants, safety constraints, and human-approval gates in view for the whole run.
- **Verification is the last gate, not the last step.** On the full path, once the work is done and the evidence is green, the agent harvests every noticed-but-unclosed item from the session, ranks 3-5 follow-ups that can be finished right now, and asks them as multi-select checkboxes in the harness's own prompt widget. The session ends with zero unexamined coding debt. When there is a plan, it must be `Done 100%` first, except a terminal task such as a render or deploy, which runs once after the sweep. A light task has no sweep: its final message names what was not checked and every open risk.

### When to use it

Use Vivera when the work is long, risky, or ends in a pull request: a new feature, a bug with an unknown cause, a change to data, payments or security, or work that another session will continue.

Skip it for a question, a harmless one-line edit, or an experiment you will throw away. The agent alone is cheaper on small tasks, and in five small coding tasks, one run each, we saw no difference in the result.

What Vivera adds is the way of working: the agent shows a design and waits for your approval, names the command and exit code behind each claim, keeps attribution lines out of commits, and splits independent work between subagents.

### Install

```bash
git clone https://github.com/belajarcarabelajar/vivera.git
cd vivera
./install.sh           # installs into every agent harness it detects
./install.sh --check   # prints check: CURRENT and exits 0 when the install is in order
```

The skills are `/vivera` and its phase skills `vivera-*` (named `super-ultra-code-plan` and `sucp-*` before 2026-11-26); `./install.sh --update` removes an install under the old names.

Run `./install.sh --dry-run` first to see what it would do without writing anything. Tiers, flags, and the other install channels are in [Quick Start & Installation](docs/guide/getting-started-quick-start-1.md).

### The Harvest Sprites

**Vivera** is a fictional name inspired by Elli, one of the characters in *Harvest Moon: Back to Nature*. The vocabulary around the pipeline borrows from the same game: skills are crops, pull requests are Blue Feather proposals, subagents are the seven Harvest Sprites (watering is keep-alive, animal care is long-lived assets, harvesting is shipping), and the PR registry is the shipping bin. The flavor is cosmetic; every command, path, and behavior in this document is literal. See [The Vivera Glossary](docs/vivera-glossary.md).

<table align="center">
  <tr>
    <td align="center"><a href="docs/guide/reference-harvest-sprites.md"><img src="docs/images/sprites/chef.png" alt="Chef, the red Harvest Sprite, laughing in a tomato hood and holding a hoe" width="72"></a><br><b>Chef</b></td>
    <td align="center"><a href="docs/guide/reference-harvest-sprites.md"><img src="docs/images/sprites/nappy.png" alt="Nappy, the orange Harvest Sprite, smiling in a pumpkin hood and holding a trowel" width="72"></a><br><b>Nappy</b></td>
    <td align="center"><a href="docs/guide/reference-harvest-sprites.md"><img src="docs/images/sprites/hoggy.png" alt="Hoggy, the yellow Harvest Sprite, asleep on its feet in a squash hood and holding a rake" width="72"></a><br><b>Hoggy</b></td>
    <td align="center"><a href="docs/guide/reference-harvest-sprites.md"><img src="docs/images/sprites/timid.png" alt="Timid, the green Harvest Sprite, looking worried in a bell pepper hood and holding a magnifier" width="72"></a><br><b>Timid</b></td>
    <td align="center"><a href="docs/guide/reference-harvest-sprites.md"><img src="docs/images/sprites/aqua.png" alt="Aqua, the light blue Harvest Sprite, calm in a blue flower hood and a white bow, holding a magnifier" width="72"></a><br><b>Aqua</b></td>
    <td align="center"><a href="docs/guide/reference-harvest-sprites.md"><img src="docs/images/sprites/staid.png" alt="Staid, the dark blue Harvest Sprite, serious in a blueberry hood and glasses, holding a clipboard" width="72"></a><br><b>Staid</b></td>
    <td align="center"><a href="docs/guide/reference-harvest-sprites.md"><img src="docs/images/sprites/bold.png" alt="Bold, the purple Harvest Sprite, grinning in an eggplant hood and holding a bug net" width="72"></a><br><b>Bold</b></td>
  </tr>
</table>

Each sprite is a named subagent with one fixed role: Chef, Nappy, and Hoggy implement, Timid and Aqua research, Staid reviews, and Bold debugs. [The Harvest Sprites](docs/guide/reference-harvest-sprites.md) has their portraits, game traits, and roles.

This documentation is also published at [vivera.belajarcarabelajar.com/docs](https://vivera.belajarcarabelajar.com/docs/), and the 1-on-1 session has its own page at [vivera.belajarcarabelajar.com/1-on-1](https://vivera.belajarcarabelajar.com/1-on-1/). A push to `main` that changes a docs input deploys the site through `.github/workflows/docs-deploy.yml`, and `bun run docs:drift` reports whether the live site serves the latest docs commit of `main`.

### Guide

The rest of the documentation lives in [`docs/guide/`](docs/guide/) and in `docs/`, one file per docs site page, in site order. A page too long for one file is split at its subsections into numbered parts.

- [Repository Structure](docs/guide/getting-started-repository-structure-1.md), continued in part [2](docs/guide/getting-started-repository-structure-2.md)
- [Quick Start & Installation](docs/guide/getting-started-quick-start-1.md), continued in part [2](docs/guide/getting-started-quick-start-2.md), [3](docs/guide/getting-started-quick-start-3.md), [4](docs/guide/getting-started-quick-start-4.md)
- [Execution Lifecycle](docs/guide/pipeline-execution-lifecycle.md)
- [Execution Model: Subagent-First, Proportional Fan-Out](docs/guide/pipeline-execution-model.md)
- [Confirmations Without Typing](docs/guide/pipeline-confirmations.md)
- [Deep Research Workflow](docs/guide/pipeline-deep-research.md)
- [Executing an ultra-plan/v1 Plan](docs/guide/pipeline-executing-a-plan.md)
- [Plan Mirroring: Obsidian and GitHub Issues](docs/guide/pipeline-plan-mirroring.md)
- [Plan Checklist (the to-do list)](docs/guide/pipeline-plan-checklist.md)
- [Pull Request Delivery & Batch Merge](docs/guide/pipeline-pr-delivery.md)
- [Mermaid Rendering](docs/guide/tooling-mermaid-rendering.md)
- [Trigger Snippets](docs/guide/tooling-trigger-snippets-1.md), continued in part [2](docs/guide/tooling-trigger-snippets-2.md), [3](docs/guide/tooling-trigger-snippets-3.md)
- [Vault Indexing & Knowledge Graph Verification](docs/guide/tooling-vault-indexing.md)
- [Plan Lifecycle Audit & Task Completion](docs/guide/tooling-lifecycle-audit.md)
- [Validation & Quality Checks](docs/guide/tooling-validation.md)
- [Companion Templates](docs/guide/reference-companion-templates.md)
- [Examples](docs/guide/reference-examples.md)
- [Third-Party Notices and Disclaimer](docs/guide/reference-third-party-notices.md)
- [License](docs/guide/reference-license.md)
- [The Vivera Glossary](docs/guide/reference-glossary.md)
- [Full Vivera Glossary](docs/vivera-glossary.md)
- [The Harvest Sprites](docs/guide/reference-harvest-sprites.md)
- [graphify Integration Integrity](docs/guide/integrations-graphify-integrity.md)
- [graphify Integration Runbook](docs/graphify-integration.md)

Vivera is an independent project, not affiliated with or endorsed by the rights holders of Harvest Moon / Story of Seasons, nor by Anthropic or OpenCode; those names are used only to refer to their works and products.
