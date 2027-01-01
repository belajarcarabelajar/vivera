# Long tasks with hidden tests

Each folder here is one coding task: a small project, one request in the words of an owner, and
tests the run never sees. The tasks are long on purpose. A short task is solved almost every time,
so it cannot show a difference between two ways of working; these are easy to finish halfway.

## Format

| Path | What it is |
|---|---|
| `<task-id>/task.json` | `id` (the folder name), `summary`, `prompt` (the whole request), `core` and `edge` (exact names of the hidden tests) |
| `<task-id>/start/` | The project as the run gets it: a Bun project without dependencies, its own tests, and a README with facts a careful reader needs |
| `<task-id>/hidden/*.test.mjs` | The hidden tests, copied to `hidden/` in the finished project for scoring, so they import from `../src/` |
| `<task-id>/solution/` | A reference solution: files laid over `start/` |

A `core` test checks something the request says. An `edge` test checks something that follows from a
file the run can read, such as the README or code that already calls the changed function.

## When a task is fair

- Every hidden test can be traced to a sentence in the request or to a file in `start/`. Exact
  names, limits and messages are in the request. Nothing tests wording or taste that is not.
- Where two readings are possible, the request picks one, or no test depends on it.
- The request never mentions the hidden tests, and nothing in the task favours a way of working: no
  word about plans, skills, subagents or reviews.
- The tests give the same result every time: no network, and the current time comes in as a value.

`scripts/paired-tasks.test.mjs` checks what a script can check, for every folder with a `task.json`:
the start state fails at least one core and one edge test, the reference solution passes all of them,
and the project's own tests pass in both.

## Adding a task

1. Write the request first, with 8 to 12 requirements that touch several files. Include one exact
   name or limit, one requirement that only the README or a caller gives away, one behavior that must
   stay, and one place where the obvious fix is wrong.
2. Write `start/` with 4 to 8 source files and a few tests that also pass after the change.
3. Write 10 to 16 hidden tests and list each name once, in `core` or in `edge`. Load a module or a
   function the run has to create with `await import()` inside its test, so one missing file does not
   fail the other tests.
4. Write `solution/` with only the files that change.
5. Run `bun test ./scripts/paired-tasks.test.mjs`.

Do not change a task after its first scored run. Make a new one instead, because old and new scores
would no longer be about the same thing.
