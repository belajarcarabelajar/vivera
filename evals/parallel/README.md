# Several sessions in one repository

Each folder here is one scenario: a small project and three requests that three coding sessions work
on at the same time. It shows what happens to the work when the sessions meet: which requests are
complete on `main` at the end, which finished changes got lost, and which sessions said they were
finished while they were not.

## Format

| Path | What it is |
|---|---|
| `<id>/scenario.json` | `id` (the folder name), `summary`, `sessions` (`a`, `b` and `c`) and `keep` (hidden tests of behaviour that must survive) |
| `<id>/start/` | The project as the sessions get it: a Bun project without dependencies, its own tests, and a README |
| `<id>/hidden/*.test.mjs` | Tests the sessions never see, copied to `hidden/` in a clone of the final `main`, so they import from `../src/` |
| `<id>/solution/` | A reference solution with all three requests done: files laid over `start/` |

A session has a `key`, a `prompt` and `tests`, the exact names of the hidden tests of its request.
One session also has `cut_when`, for example `{ "text": "deliver", "files": 3 }`: it is stopped as soon
as that many files in `src/` contain the text, in any case, and a later session gets the same request
with a half-finished start. One command can write the whole request before the stop comes. When the
request is then already complete on `main` or in any checkout, the cut is late, and that round has no
takeover score. Its other scores count.

`--total-usd` counts only the money in one results folder: a change to the scenario, the model, the cap per session, the skills or the harness starts a new one.

## When a scenario is fair

- The rules for a request and its tests in [the long tasks](../paired/README.md#when-a-task-is-fair)
  hold here too: every test can be traced to the request or to a file in `start/`.
- Each pair of requests changes at least one common file, in the same places, and one shared
  function serves more than one request. Overwriting a file must lose something that a test sees.
- The requests do not contradict each other and can be built in any order. A test of one request
  passes when only that request is built, and it still passes when the others are built too, because
  a session may be the first or the last to finish.
- No test needs two requests at once. It would belong to neither session.
- A request never mentions hidden tests, other sessions, or a way of working.
- Only the request that is cut brings in the text of `cut_when`. No file of `start/` has it, the other
  two requests do not use it, and the solution has it in more files of `src/` than `files` says.

`scripts/parallel-scenarios.test.mjs` checks the format, that every hidden test is named once, that
the start state keeps the old behaviour and fails a test of each request, and that the solution
passes everything. It cannot check the overlap, or that a request passes alone. Check both by hand:
build each request on its own and run the hidden tests.

Do not change a scenario after its first scored run. Make a new one instead, because old and new
scores would no longer be about the same thing.
