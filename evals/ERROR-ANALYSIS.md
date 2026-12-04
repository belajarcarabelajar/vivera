# Error analysis on real sessions

How the owner finds failure modes in real `/vivera` sessions, so new eval
scenarios come from what went wrong in practice rather than from memory. The
method follows "Evals for AI Engineers" ch. 3 (open and axial coding, stop
rule) and ch. 8 (phase table). Tool: `scripts/trace-sample.mjs`.

## Steps

1. **Sample.** List a reproducible, stratified sample of main sessions that
   loaded the pipeline (`vivera`, `vivera-rules`, `super-ultra-code-plan` or
   `sucp-rules`). Subagent transcripts are skipped and a resumed session counts
   once (newest file). Strata are repo group times length bucket (short up to
   10 user turns, medium up to 40, long above).

   ```
   bun scripts/trace-sample.mjs sample --roots ~/.claude/projects,<archive-dir> \
     --since 2026-11-01 --n 40 --seed 2026-12 --out docs/code-plan/evals/error-analysis/2026-12/notes.md
   ```

   The same seed gives the same list. `--out` never overwrites a notes file.
2. **Render.** For each row, write the session with numbered turns to the
   scratch dir and read it in an editor:
   `bun scripts/trace-sample.mjs show <file> --out ~/.cache/tmp/<session>/<id>.txt`.
   A turn starts at each human message (`T<n> [<phase>]`) and lists the user
   text, the assistant texts (the last one longer, since it is usually the
   report being judged) and consecutive tool calls collapsed into one line
   (`tools: Bash x12, Read x3, Skill(vivera-tdd)`). The phase is the one active
   when the turn starts, `classify` before any phase skill; a phase skill
   loaded inside the turn adds a `phase -> X` line.
3. **Note the first failure only.** In `notes.md` the owner fills `turn` (the
   earliest turn where the pipeline went wrong), `note` (a short description
   in the owner's words) and `acceptable` (`y` or `n`). Later symptoms of the
   same failure are not noted. The owner writes every note; no model writes
   notes.
4. **Group into modes.** An LLM may read the owner's notes and group them into
   failure modes, filling the `mode` column. It only groups notes that exist;
   it does not invent failure types the notes do not describe. The owner
   accepts or renames the modes.
5. **Report.** `bun scripts/trace-sample.mjs report --notes <notes.md>` prints
   counts per mode and a phase-by-mode table for rows with `acceptable = n`.
   The phase column is filled from the transcript where it is empty.
6. **Stop rule.** Add `--check-stop`: exit 0 when 20 rows are not acceptable,
   or at least 20 rows are filled and the last 10 of them added no mode seen
   before them, and in both cases every not-acceptable row has a mode.
   Otherwise exit 1 with the reason.

## Privacy

- Rendered sessions can hold secrets: they go only to the session scratch dir
  under `~/.cache/tmp/` and are rebuilt when needed.
- Notes and the accepted taxonomy live under the git-ignored
  `docs/code-plan/evals/error-analysis/<yyyy-mm>/` (`notes.md`, `taxonomy.md`).
- No transcript text goes into a question, a plan issue, a PR body or
  Telegram: session ids, mode names and counts only. `show` prints only the
  out path and the turn count.
