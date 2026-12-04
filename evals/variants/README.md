# Scenario variants

A variant is a copy of one scenario in `evals/scenarios/` that differs only in wording: a casual rephrasing, an Indonesian translation, a shorter prompt. Everything else (fixture, assertions, turn count, max_turns, permission mode, tools, overlay) stays identical, so a variant measures how much a behaviour depends on the exact words of the prompt.

## Format

Each `*.json` file here is the base scenario with these differences only:

- `id`: `<base id>--<suffix>`, for example `gate-bounded-unapproved--id-casual`. The file name is the id plus `.json`.
- `variant_of`: the base scenario id; `evals/scenarios/<variant_of>.json` must exist.
- `prompt`, or the `prompt` of each turn in a multi-turn scenario: the reworded text.
- `behaviour`: optional, may describe the wording being tested.

`scripts/lib/eval-variants.test.mjs` checks every file here against its base and fails on any other added, removed or changed key. Run it with `HEAVY_LOCAL=iterasi bun test scripts/lib/eval-variants.test.mjs`. This README is not a variant and is skipped.

## Running

Variants never join the gate run or the baseline: the default `--scenarios` is `evals/scenarios`, and the scenario tests read only that directory. Run them on their own:

```sh
bun scripts/eval-run.mjs --scenarios evals/variants --out <file.json>
```

Fixtures come from `evals/fixtures` (the runner reads `<dir>/../fixtures`). A variant run calls the model and costs money, like any eval run: ask the owner before starting one, and run it on `ma-run` with a budget cap.

## Reading the result

Compare each variant with its base from the same run or the current baseline. A variant that flips against a base that passes reliably is a brittleness signal: the behaviour hangs on the wording rather than on the rule. Failing variant attempts can be labelled like any other attempt (`evals/LABELS.md`) before they are counted as real failures.
