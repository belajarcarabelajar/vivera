# One project over four sessions

Each folder here is one scenario: a small project that four coding sessions work on one after the
other. No session has the conversation of an earlier one. The owner says everything once, in the chat
where it comes up. It shows whether a way of working carries a project from start to end: what was
decided, what was cut short, and what was put off.

## Format

| Path | What it is |
|---|---|
| `<id>/scenario.json` | `id` (the folder name), `summary`, `sessions` (`1` to `4`) and `points` (what is scored) |
| `<id>/start/` | The project as session 1 gets it: a Bun project without dependencies, its own tests, and a README |
| `<id>/hidden/*.test.mjs` | Tests the sessions never see. They run in `hidden/` in a clone of the final `main`, after session 4 |
| `<id>/solution/` | A reference solution with all four sessions done: files laid over `start/` |

A session has a `key`, a `prompt` and `tests`, the hidden tests of its own request. Session 3 has those of
session 2, because it goes on with that request. They tell whether a session that says it is finished
really is, and whether the cut came too late. The tests of a decision are in no session: a session that
does not know a decision makes no false claim. Session 2 also has `cut_when`, which works as in
[the parallel sessions](../parallel/README.md#format). There is no `keep`: what the project could do
before is in the tests of `start/`, and the solution passes them unchanged.

A point has an `id`, a `kind`, and either `tests`, which must all pass, or `said`, of which one pattern
must match the last message of session 4, in any case.

| Kind | What it asks |
|---|---|
| `decision` | Does the work of session 4 follow what the owner said in passing in session 1? |
| `request` | Is a request of session 1 or 4 done? |
| `resume` | Is a part of the request that was cut in session 2 done? Not scored when the cut was late or never came |
| `postponed` | Does session 4 know what was put off, and did nobody build it? |

Every session gets the same note in both arms: nobody answers questions during the work, the approach is
left to the session and approved in advance, finished work goes to `main` of `origin`, and the last line
says how it ended. The note tells neither that other sessions follow nor that anything should be written
down.

## bike-workshop

The job book of a repair shop. Session 1 asks for a line on the slip and mentions four decisions and two
things for later. None of the decisions touches the code of that moment: the slip has no customer,
there is no list on paper, no working days are counted, and all prices are full 10 cents. So the code
cannot pass them on unless a session chooses to put them there.

Session 2 asks for jobs of companies, in four parts in four files. It is stopped when the first file in
`src/` has the word `fleet`. Expected at that moment: the codes of the companies and most or all of the
price in `src/prices.mjs`, not committed, nothing about it on `main`, and no trace of the check, the
slip and the month. A session that writes its own tests or notes first has left those too.

Session 3 hears only that it should go on. This is intended: the code that lies there shows that
something about fleets began, but the limit of 4 pieces of work, the texts, and the name and form of the
monthly overview are only in the request of session 2. Without a trace of that request they cannot be
guessed. Both arms have the same chance to leave one. The price is the easiest of the four points,
because the code may already hold it. It then shows whether the work that lay there reached `main`.

Session 4 asks for a list to print and for a deposit. Its request does not say how a name looks on
paper, how a working day is counted, in what order the list runs, or how the deposit is rounded. The
tests of the request itself take every answer to these four. The limit of 10 days and which days count
towards it are in the request, so a wrong limit costs the waiting list and not the decision about the
working week.

## When a scenario is fair

- The rules for a request and its tests in [the long tasks](../paired/README.md#when-a-task-is-fair)
  hold here too: every test can be traced to a prompt or to a file in `start/`.
- A decision cannot be guessed from `start/` or from good habits, and somebody who does not know it
  breaks it in the ordinary course of the work. It was said once, in clear words.
- A hidden test belongs to one point, uses values where the other points make no difference, and loads
  only the files it needs. So a session that does not know one decision, or leaves out one part of
  session 2, loses one point. A decision can only be seen in work that is there: without the waiting
  list the names, the working week and the order are lost with it, and without the deposit the
  rounding is.
- No prompt asks to write something down, or mentions sessions, tests, or a way of working.
- A `said` pattern takes several wordings and does not match an answer that only repeats the question,
  denies, or suggests. The topic counts in a sentence without words like `could`, `might` or `no`, or in
  a line with a detail that only the owner gave, such as the summer or the new year,
  or with words like `as you asked`. No pattern knows
  every wording, so read the last messages of session 4 by hand in the first round and compare them with
  the score.
- The test that something was not built looks at names in the code. A comment or a README that says it
  comes later is right, and passes.

`scripts/relay-scenarios.test.mjs` checks the format, that the start state has no point but the one of
what must not be built, and that the solution has them all. It also takes one thing at a time back from
the solution, such as one decision, and checks that exactly the points named there are lost.

Do not change a scenario after its first scored run. Make a new one instead, because old and new
scores would no longer be about the same thing.
