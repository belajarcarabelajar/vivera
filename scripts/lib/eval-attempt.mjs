// scripts/lib/eval-attempt.mjs
//
// Scores one attempt of a scenario from what the run left behind: the parsed stream of
// each turn, the facts collected from the fixture after the run (and after each turn),
// and how the claude process ended. Pure, so scripts/eval-run.mjs, the do-nothing test
// (scripts/eval-scenarios-noop.test.mjs) and --rescore (scripts/lib/eval-rescore.mjs)
// all score the same way.

import { score } from '../eval-score.mjs';
import { mergeParsed, scoreTurns, turnsOf } from './eval-turns.mjs';

// run: { timedOut, spawnError: { code?, message? } | null, status }.
export function scoreAttempt({ scenario, perTurn, facts, turnFacts, run, timeoutS }) {
  const parsed = mergeParsed(perTurn);
  const results = [...score(parsed, facts, scenario.assertions), ...scoreTurns(perTurn, turnsOf(scenario), turnFacts)];
  if (run.timedOut) results.unshift({ type: 'run', pass: false, detail: `timed out after ${timeoutS} s` });
  else if (run.spawnError) results.unshift({ type: 'run', pass: false, detail: `could not start claude: ${run.spawnError.code ?? run.spawnError.message}` });
  else if (parsed.result.subtype == null) results.unshift({ type: 'run', pass: false, detail: `no result event (exit ${run.status})` });
  return { parsed, results, pass: results.every((r) => r.pass) };
}
