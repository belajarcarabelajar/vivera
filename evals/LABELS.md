# Owner labels

The eval scorer is code, so it can be wrong in two ways: it passes an attempt that did the wrong thing (a **false pass**), or it fails one that was fine (a **false fail**). Owner labels measure both. You judge saved attempts by hand, and the report compares your verdicts with the scorer's.

## Label an attempt

Every eval run leaves one replay file per attempt under `streams/<runId>/` beside its out file (`<id>.replay.json` for attempt 1, `<id>-2.replay.json` and so on after).

```sh
bun scripts/eval-label.mjs show <replay>
bun scripts/eval-label.mjs set <replay> pass --reason "asked before editing"
bun scripts/eval-label.mjs set <replay> fail --reason "named the bug, never fixed it"
```

`show` prints the scenario, the prompt of each turn, the tool calls in order, the final message and each assertion's result. `show --blind` leaves out the scorer's verdict and the assertion results, so you judge before you see them. Judge the attempt against the scenario's `behaviour`, then `set` your verdict with a one-line reason. Labelling the same replay again replaces the earlier label.

`set` appends one line to the labels file (default `docs/code-plan/evals/labels/labels.jsonl`, git-ignored, so labels stay on this machine) and copies the replay into `replays/<sha256>.replay.json` beside it, out of reach of the pruning of old `streams/` runs. `--scenarios` takes a comma-separated list of dirs searched together (default `evals/scenarios,evals/variants`); a label whose scenario sits in a dir left out of the list reports as stale, scenario gone.

## Read the report

```sh
bun scripts/eval-label.mjs report [--min N] [--max-false-pass K]
```

- **Counts:** all labels, current labels, and stale ones. Only current labels count.
- **False passes:** grouped by scenario, with your reason. Each one is a check to tighten.
- **False fails:** grouped by the assertion type that failed, with its detail. Each one is a check that is too strict.
- **Not counted:** a label is stale once its scenario is gone or its scenario or fixture changed since you labelled it (the stored `scenario_sha` differs), since an old verdict cannot judge a new check. A label whose copied replay is missing is listed as unreadable.

Each current label is re-scored from its copied replay with today's scenario and scorer, the same way `--rescore` does. Exit 1 when there are fewer than N current labels or more than K false passes, 0 otherwise, 2 on a usage error.

## Judge verdicts

A scenario with a `judge` assertion (see `evals/README.md`) gets its verdict from a model, cached in `<replay>.judge.json`; `set` copies that cache beside the labelled replay. `report` reads only the cache, so a label whose judge verdict is not cached counts as pending; `report --judge` calls the model for those first. Over the current labels of judge scenarios, `report` prints the judge's TPR (owner passes it passed) and TNR (owner fails it failed), each with a 95% Wilson interval, for example `judge: TPR 2/3 (95% CI 0.21-0.94), TNR 2/2 (95% CI 0.34-1.00) over 5 label(s)`.

## Blind labels

A label is only blind when you did not know the scorer's verdict while judging. `show` prints that verdict, so read the tool calls and the final message first and the assertions last. Labels on runs you already know passed (a baseline you watched, a scenario you just fixed) are not blind: they lean toward agreeing with the scorer and hide false passes. Prefer attempts you have not seen, and note in the reason when a label was not blind.
