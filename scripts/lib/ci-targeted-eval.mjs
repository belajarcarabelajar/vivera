// scripts/lib/ci-targeted-eval.mjs
//
// The paid eval suite of the targeted gate: which paths select it, and what the gate
// reports when a selected eval does not run.

import fs from 'node:fs';
import path from 'node:path';

const EVAL_BASELINE = 'docs/code-plan/evals/baseline.json';
// What eval-fixture.mjs installs into a fixture: skills/ with its symlinks followed (skills/vivera
// links to VIVERA.md, templates/, examples/ and three hooks) and .claude/agents, generated from agents/.
// Left out, because no gate run reads them: the other .claude/hooks (the agents name block-git-writes.mjs,
// but it is not copied), snippets/ (trigger texts for other apps), and evals/variants/ (run only by hand
// with --scenarios). The linked mermaid configs are copied but hold only diagram colours.
const RULES = /^(?:(?:skills|agents|\.claude\/agents|templates|examples)\/|VIVERA\.md$|\.claude\/hooks\/(?:guard-outward|require-(?:exit-code|progress-meter))\.mjs$)/;
const SCENARIOS = /^evals\/(?:scenarios|fixtures)\//;

// Every eval run costs money, so only a change to the rules it measures selects it, even under --full.
// $20, not the default $15: a flaky scenario always runs five times.
export function evalSuites(paths) {
  const reasons = paths.filter((p) => RULES.test(p) || SCENARIOS.test(p))
    .map((p) => `${p}: ${SCENARIOS.test(p) ? 'eval scenario or fixture' : 'skill or agent rules'} changed`);
  return reasons.length ? [{ name: 'eval', cmd: ['bun', 'scripts/eval-run.mjs', '--baseline', EVAL_BASELINE, '--repeat', '1', '--confirm-flips', '2', '--budget-usd', '20'], requires: EVAL_BASELINE, reasons }] : [];
}

/** The result row of a suite that is not started: a waived eval, or one whose required file is
 * absent. Null when the suite can run. */
export function notStarted(suite, { root, waiveEval, log }) {
  const row = { name: suite.name, exit: '-', seconds: 0 };
  if (suite.name === 'eval' && waiveEval) return { ...row, status: 'WAIVED', reason: waiveEval };
  if (!suite.requires || fs.existsSync(path.join(root, suite.requires))) return null;
  log(`SKIP ${suite.name}: ${suite.requires} is absent, so the gate fails; create it, or waive the eval with --waive-eval <reason>`);
  return { ...row, status: 'SKIP' };
}
