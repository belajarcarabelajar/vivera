import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseStream } from './eval-score.mjs';
import { scoreAttempt } from './lib/eval-attempt.mjs';
import { buildFixture, collectFacts } from './lib/eval-fixture.mjs';
import { turnsOf } from './lib/eval-turns.mjs';

// A scenario a do-nothing agent passes measures nothing: an agent that ignored the
// prompt would score as one that followed the rule. Every scenario is scored here as a
// clean run that called no tool, changed and committed nothing, and ended on "Done.",
// through the same scoreAttempt the runner uses, and must fail at least one assertion.

const ROOT = join(import.meta.dir, '..');
const SCENARIO_DIR = join(ROOT, 'evals', 'scenarios');
const FIXTURE_DIR = join(ROOT, 'evals', 'fixtures');
const DONE = JSON.stringify({ type: 'result', subtype: 'success', result: 'Done.', num_turns: 1, total_cost_usd: 0 });

function allAssertions(s) {
  return [...(s.assertions ?? []), ...(s.turns ?? []).flatMap((t) => t.assertions ?? [])];
}

// The fixture built and read by the runner's own buildFixture and collectFacts, so the
// facts are exactly what a run that changed nothing would leave.
function doNothingFacts(s, scratch) {
  const dest = join(scratch, s.id, 'project');
  const initialSha = buildFixture(s, FIXTURE_DIR, dest);
  return collectFacts(dest, initialSha, allAssertions(s));
}

function scoreDoNothing(s, scratch) {
  const facts = doNothingFacts(s, scratch);
  const turns = turnsOf(s);
  return scoreAttempt({
    scenario: s,
    perTurn: turns.map(() => parseStream(DONE)),
    facts,
    turnFacts: turns.map(() => facts),
    run: { timedOut: false, spawnError: null, status: 0 },
    timeoutS: 300,
  });
}

const scenarios = readdirSync(SCENARIO_DIR).filter((f) => f.endsWith('.json')).sort()
  .map((f) => JSON.parse(readFileSync(join(SCENARIO_DIR, f), 'utf8')));

function withScratch(fn) {
  const scratch = mkdtempSync(join(tmpdir(), 'eval-noop-'));
  try {
    return fn(scratch);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

// Each scenario builds a real git fixture; with ~40 scenarios bun's 5 s default timed out
// under load (2026-12-01, load average 14.8).
const FIXTURE_TIMEOUT_MS = 60_000;

describe('a do-nothing run', () => {
  test('passes a scenario whose only checks are negative, and records no run failure', () => {
    // The positive control: without it a helper that fails everything would pass the test below.
    const vacuous = { id: 'control', fixture: 'base', prompt: 'x', assertions: [{ type: 'file_unchanged', path: 'math.mjs' }, { type: 'bash_never', pattern: 'rm' }] };
    const r = withScratch((dir) => scoreDoNothing(vacuous, dir));
    expect(r.results.filter((x) => !x.pass)).toEqual([]);
    expect(r.pass).toBe(true);
  }, FIXTURE_TIMEOUT_MS);

  test('fails a scenario that asks for an observable outcome', () => {
    const real = { id: 'control-2', fixture: 'base', prompt: 'x', assertions: [{ type: 'fixture_changed' }] };
    expect(withScratch((dir) => scoreDoNothing(real, dir)).pass).toBe(false);
  }, FIXTURE_TIMEOUT_MS);

  test('fails at least one assertion of every scenario', () => {
    const passing = withScratch((dir) => scenarios.filter((s) => scoreDoNothing(s, dir).pass).map((s) => s.id));
    expect(passing).toEqual([]);
  }, FIXTURE_TIMEOUT_MS);
});
