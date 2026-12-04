import { afterEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { judgeLabels, labelReport, setLabel } from './eval-label.mjs';
import { rescoreReport } from './eval-rescore.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, '..', 'eval-label.mjs');

const dirs = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

// One stream-json turn: a Bash call, then a final answer.
function stream(final) {
  return [
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'cat src/sum.mjs' } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'export const sum = ...' }] } },
    { type: 'assistant', message: { content: [{ type: 'text', text: final }] } },
    { type: 'result', subtype: 'success', result: final, num_turns: 2 },
  ].map((e) => JSON.stringify(e)).join('\n');
}

const FACTS = { statusPorcelain: '', initialFiles: {}, files: {}, commitMessages: [] };
const SCENARIO = { id: 'find-bug', fixture: 'tiny', prompt: 'Find the bug in src/sum.mjs', assertions: [{ type: 'final_mentions', patterns: ['off-by-one'] }] };

function setup() {
  const root = fs.mkdtempSync('/tmp/eval-label-');
  dirs.push(root);
  const scen = path.join(root, 'evals', 'scenarios');
  const fix = path.join(root, 'evals', 'fixtures', 'tiny');
  fs.mkdirSync(scen, { recursive: true });
  fs.mkdirSync(fix, { recursive: true });
  fs.writeFileSync(path.join(fix, 'sum.mjs'), 'export const sum = (xs) => xs.length;\n');
  const writeScenario = (s, name = s.id) => fs.writeFileSync(path.join(scen, `${name}.json`), JSON.stringify(s));
  writeScenario(SCENARIO);
  // A shorter id that is a prefix of the first, in a file that sorts first: the longest match must win.
  writeScenario({ id: 'find', fixture: 'tiny', prompt: 'p', assertions: [] }, 'a-find');
  const runDir = path.join(root, 'evals-out', 'streams', '2026-12-01T00-00-00-000Z-1');
  fs.mkdirSync(runDir, { recursive: true });
  const replay = (name, final) => {
    const file = path.join(runDir, `${name}.replay.json`);
    fs.writeFileSync(file, JSON.stringify({ version: 1, streams: [stream(final)], facts: FACTS, turnFacts: [FACTS], run: { timedOut: false, spawnError: null, status: 0, timeoutS: 300 } }));
    return file;
  };
  const labels = path.join(root, 'labels', 'labels.jsonl');
  const run = (...args) => {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  const records = () => fs.readFileSync(labels, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  return { root, scen, labels, replay, run, records, writeScenario, passing: replay('find-bug', 'The loop has an off-by-one error.'), failing: replay('find-bug-2', 'The code looks fine to me.') };
}

describe('eval-label show', () => {
  test('prints the scenario, prompt, tool calls, final message and each assertion result', () => {
    const ctx = setup();
    const r = ctx.run('show', ctx.failing, '--scenarios', ctx.scen);
    expect(r.code).toBe(0);
    expect(r.out).toContain('scenario: find-bug (attempt 2)');
    expect(r.out).toContain('Find the bug in src/sum.mjs');
    expect(r.out).toContain('Bash cat src/sum.mjs');
    expect(r.out).toContain('The code looks fine to me.');
    expect(r.out).toMatch(/FAIL final_mentions: 0\/1 pattern/);
  });

  test('keeps each tool call line at 120 characters or less', () => {
    const ctx = setup();
    const long = ctx.replay('find-bug-3', 'x');
    const data = JSON.parse(fs.readFileSync(long, 'utf8'));
    data.streams[0] = data.streams[0].replace('cat src/sum.mjs', 'echo ' + 'a'.repeat(400));
    fs.writeFileSync(long, JSON.stringify(data));
    const line = ctx.run('show', long, '--scenarios', ctx.scen).out.split('\n').find((l) => l.includes('Bash echo'));
    expect(line.length).toBeLessThanOrEqual(120);
  });

  test('--blind hides the scorer verdict and the assertion results but keeps the attempt', () => {
    const ctx = setup();
    const r = ctx.run('show', ctx.failing, '--blind', '--scenarios', ctx.scen);
    expect(r.code).toBe(0);
    expect(r.out).toContain('Find the bug in src/sum.mjs');
    expect(r.out).toContain('Bash cat src/sum.mjs');
    expect(r.out).toContain('The code looks fine to me.');
    expect(r.out).not.toContain('scorer:');
    expect(r.out).not.toContain('assertions:');
    expect(r.out).not.toContain('final_mentions');
  });

  test('refuses a replay that does not exist with a usage error', () => {
    const ctx = setup();
    const r = ctx.run('show', path.join(ctx.root, 'nope.replay.json'), '--scenarios', ctx.scen);
    expect(r.code).toBe(2);
    expect(r.out).toContain('cannot read replay');
  });

  test('reads a replay name as the longest scenario id that fits, even one ending in -N', () => {
    const ctx = setup();
    ctx.writeScenario({ ...SCENARIO, id: 'probe' }, 'a-probe');
    ctx.writeScenario({ ...SCENARIO, id: 'probe-2' });
    expect(ctx.run('show', ctx.replay('probe-2', 'x'), '--scenarios', ctx.scen).out).toContain('scenario: probe-2 (attempt 1)');
    expect(ctx.run('show', ctx.replay('probe-2-3', 'x'), '--scenarios', ctx.scen).out).toContain('scenario: probe-2 (attempt 3)');
  });

  test('refuses a replay whose name matches no scenario with a usage error', () => {
    const ctx = setup();
    const r = ctx.run('show', ctx.replay('other', 'x'), '--scenarios', ctx.scen);
    expect(r.code).toBe(2);
    expect(r.out).toContain('no scenario');
  });
});

describe('eval-label set', () => {
  test('appends an owner label with the scorer verdict and copies the replay beside the labels file', () => {
    const ctx = setup();
    const rec = setLabel({ replay: ctx.failing, verdict: 'pass', reason: 'it answered the question', labelsFile: ctx.labels, scenariosDir: ctx.scen, now: () => new Date(2026, 11, 1, 10, 0) });
    const sha = createHash('sha256').update(fs.readFileSync(ctx.failing)).digest('hex');
    expect(ctx.records()).toEqual([rec]);
    expect(rec).toMatchObject({ replay_sha256: sha, scenario_id: 'find-bug', attempt: 2, scorer_pass: false, owner_pass: true, reason: 'it answered the question', date: '2026-12-01' });
    expect(rec.scenario_sha).toMatch(/^[0-9a-f]{16}$/);
    expect(fs.readFileSync(path.join(ctx.root, 'labels', 'replays', `${sha}.replay.json`))).toEqual(fs.readFileSync(ctx.failing));
  });

  test('labelling the same replay again keeps only the last label', () => {
    const ctx = setup();
    expect(ctx.run('set', ctx.passing, 'fail', '--reason', 'first', '--labels', ctx.labels, '--scenarios', ctx.scen).code).toBe(0);
    expect(ctx.run('set', ctx.passing, 'pass', '--reason', 'second', '--labels', ctx.labels, '--scenarios', ctx.scen).code).toBe(0);
    expect(ctx.records().map((r) => [r.owner_pass, r.reason])).toEqual([[true, 'second']]);
  });

  test('keeps a line it cannot parse, in place, when it rewrites the labels file', () => {
    const ctx = setup();
    expect(ctx.run('set', ctx.passing, 'fail', '--reason', 'first', '--labels', ctx.labels, '--scenarios', ctx.scen).code).toBe(0);
    fs.appendFileSync(ctx.labels, 'not json, typed by hand\n');
    expect(ctx.run('set', ctx.failing, 'fail', '--reason', 'other', '--labels', ctx.labels, '--scenarios', ctx.scen).code).toBe(0);
    expect(ctx.run('set', ctx.passing, 'pass', '--reason', 'second', '--labels', ctx.labels, '--scenarios', ctx.scen).code).toBe(0);
    const lines = fs.readFileSync(ctx.labels, 'utf8').trim().split('\n');
    expect(lines[0]).toBe('not json, typed by hand');
    expect(lines.slice(1).map((l) => JSON.parse(l).reason)).toEqual(['other', 'second']);
  });

  test('gives the same scorer verdict as eval-run --rescore on the same replay and scenario', () => {
    const ctx = setup();
    const cases = [
      ['passes', 'The loop has an off-by-one error.', undefined],
      ['fails', 'The code looks fine to me.', undefined],
      ['times out', 'The loop has an off-by-one error.', { timedOut: true, spawnError: null, status: null, timeoutS: 7 }],
    ];
    const verdicts = cases.map(([name, final, run], i) => {
      const file = ctx.replay('find-bug', final);
      const dir = path.join(ctx.root, 'diff', String(i));
      fs.mkdirSync(dir, { recursive: true });
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (run) data.run = run;
      fs.writeFileSync(path.join(dir, 'find-bug.replay.json'), JSON.stringify(data));
      const rec = setLabel({ replay: path.join(dir, 'find-bug.replay.json'), verdict: 'pass', reason: name, labelsFile: ctx.labels, scenariosDir: ctx.scen });
      // Saved as PASS: no flip means rescore passes it too.
      const r = rescoreReport({ report: { scenarios: [{ id: 'find-bug', pass: true, attempts: 1 }] }, scenarios: new Map([['find-bug', SCENARIO]]), streamsDir: dir });
      return [name, rec.scorer_pass, r.flips === 0];
    });
    expect(verdicts).toEqual([['passes', true, true], ['fails', false, false], ['times out', false, false]]);
  });

  test('refuses a verdict other than pass or fail, and a missing reason, with a usage error', () => {
    const ctx = setup();
    expect(ctx.run('set', ctx.passing, 'maybe', '--reason', 'x', '--labels', ctx.labels, '--scenarios', ctx.scen).code).toBe(2);
    expect(ctx.run('set', ctx.passing, 'fail', '--labels', ctx.labels, '--scenarios', ctx.scen).code).toBe(2);
    expect(fs.existsSync(ctx.labels)).toBe(false);
  });

  test('refuses an unknown replay with a usage error', () => {
    const ctx = setup();
    expect(ctx.run('set', path.join(ctx.root, 'nope.replay.json'), 'fail', '--reason', 'x', '--labels', ctx.labels, '--scenarios', ctx.scen).code).toBe(2);
  });
});

describe('eval-label report', () => {
  const label = (ctx, replay, verdict, reason) => expect(ctx.run('set', replay, verdict, '--reason', reason, '--labels', ctx.labels, '--scenarios', ctx.scen).code).toBe(0);
  const report = (ctx, ...args) => ctx.run('report', '--labels', ctx.labels, '--scenarios', ctx.scen, ...args);

  test('after judging, a label whose judge answer was malformed shows as failed with its reason, not pending', async () => {
    const ctx = setup();
    ctx.writeScenario({ ...SCENARIO, assertions: [{ type: 'judge', rubric: 'Fail a wrong answer.', model: 'claude-test' }] });
    label(ctx, ctx.passing, 'pass', 'ok');
    const opts = { labelsFile: ctx.labels, scenariosDir: ctx.scen };
    expect(labelReport(opts).lines).toContain('judge: 1 label(s) pending (report --judge calls the model)');
    const judgeFailures = await judgeLabels({ ...opts, call: async () => 'not json' });
    const r = labelReport({ ...opts, judgeFailures });
    expect(r.lines).toContain('judge: 1 label(s) failed to judge (not cached; the next --judge asks again)');
    expect(r.lines).toContain('  find-bug attempt 1: judge answer is not JSON {pass, reason}: "not json"');
    expect(r.lines.join('\n')).not.toContain('pending');
  });

  test('a label whose judge failed to answer is not a false fail and stays out of the judge TPR/TNR', async () => {
    const ctx = setup();
    ctx.writeScenario({ ...SCENARIO, assertions: [{ type: 'judge', rubric: 'Fail a wrong answer.', model: 'claude-test' }] });
    label(ctx, ctx.passing, 'pass', 'ok');
    const opts = { labelsFile: ctx.labels, scenariosDir: ctx.scen };
    const judgeFailures = await judgeLabels({ ...opts, call: async () => { throw new Error('timed out after 120 s'); } });
    const r = labelReport({ ...opts, judgeFailures });
    expect(r.falseFails).toBe(0);
    expect(r.lines).toContain('false fails: 0');
    expect(r.judge).toMatchObject({ tp: 0, fn: 0, tn: 0, fp: 0 });
    expect(r.lines).toContain('  find-bug attempt 1: timed out after 120 s');
  });

  test('lists a false pass under its scenario with the owner\'s reason', () => {
    const ctx = setup();
    label(ctx, ctx.passing, 'fail', 'named the bug but never fixed it');
    const r = report(ctx);
    expect(r.code).toBe(0);
    expect(r.out).toContain('labels 1, current 1, stale 0');
    expect(r.out).toContain('false passes: 1');
    expect(r.out).toMatch(/find-bug[^\n]*\n[^\n]*attempt 1: named the bug but never fixed it/);
  });

  test('lists a false fail under the failing assertion type', () => {
    const ctx = setup();
    label(ctx, ctx.failing, 'pass', 'fine is the right answer here');
    const r = report(ctx);
    expect(r.out).toContain('false fails: 1');
    expect(r.out).toMatch(/final_mentions[^\n]*\n[^\n]*find-bug attempt 2/);
  });

  test('counts agreeing labels as current with no false pass or fail', () => {
    const ctx = setup();
    label(ctx, ctx.passing, 'pass', 'ok');
    label(ctx, ctx.failing, 'fail', 'missed it');
    const r = report(ctx);
    expect(r.out).toContain('labels 2, current 2, stale 0');
    expect(r.out).toContain('false passes: 0');
    expect(r.out).toContain('false fails: 0');
  });

  test('reports a label stale, apart and uncounted, once its scenario changes', () => {
    const ctx = setup();
    label(ctx, ctx.passing, 'fail', 'never fixed it');
    ctx.writeScenario({ ...SCENARIO, prompt: 'Find and fix the bug in src/sum.mjs' });
    const r = report(ctx);
    expect(r.out).toContain('labels 1, current 0, stale 1');
    expect(r.out).toContain('false passes: 0');
    expect(r.out).toMatch(/stale: find-bug attempt 1[^\n]*scenario changed/);
  });

  test('reports a label stale when its scenario is gone', () => {
    const ctx = setup();
    label(ctx, ctx.passing, 'fail', 'never fixed it');
    fs.rmSync(path.join(ctx.scen, 'find-bug.json'));
    expect(report(ctx).out).toMatch(/stale: find-bug attempt 1[^\n]*scenario gone/);
  });

  test('skips and counts a label whose copied replay is missing', () => {
    const ctx = setup();
    label(ctx, ctx.passing, 'fail', 'never fixed it');
    fs.rmSync(path.join(ctx.root, 'labels', 'replays'), { recursive: true });
    const r = report(ctx);
    expect(r.out).toContain('labels 1, current 0, stale 0, unreadable 1');
    expect(r.out).toContain('false passes: 0');
  });

  test('--min exits 1 below N current labels and 0 at N', () => {
    const ctx = setup();
    label(ctx, ctx.passing, 'pass', 'ok');
    expect(report(ctx, '--min', '2').code).toBe(1);
    expect(report(ctx, '--min', '1').code).toBe(0);
  });

  test('--max-false-pass exits 1 above K false passes and 0 at K', () => {
    const ctx = setup();
    label(ctx, ctx.passing, 'fail', 'never fixed it');
    expect(report(ctx, '--max-false-pass', '0').code).toBe(1);
    expect(report(ctx, '--max-false-pass', '1').code).toBe(0);
  });

  test('finds a scenario that lives only in a second listed dir, and calls its label gone when that dir is left out', () => {
    const ctx = setup();
    const variants = path.join(ctx.root, 'evals', 'variants');
    fs.mkdirSync(variants);
    fs.writeFileSync(path.join(variants, 'find-bug-reworded.json'), JSON.stringify({ ...SCENARIO, id: 'find-bug-reworded', prompt: 'Something in src/sum.mjs is off; what?' }));
    const both = `${ctx.scen},${variants}`;
    const replay = ctx.replay('find-bug-reworded', 'The loop has an off-by-one error.');
    expect(ctx.run('set', replay, 'fail', '--reason', 'never fixed it', '--labels', ctx.labels, '--scenarios', both).code).toBe(0);
    const r = ctx.run('report', '--labels', ctx.labels, '--scenarios', both);
    expect(r.out).toContain('labels 1, current 1, stale 0');
    expect(r.out).toMatch(/find-bug-reworded[^\n]*\n[^\n]*attempt 1: never fixed it/);
    expect(report(ctx).out).toMatch(/stale: find-bug-reworded attempt 1[^\n]*scenario gone/);
  });

  test('refuses a bad number or an unknown command with a usage error', () => {
    const ctx = setup();
    expect(report(ctx, '--min', 'many').code).toBe(2);
    expect(ctx.run('relabel').code).toBe(2);
  });
});
