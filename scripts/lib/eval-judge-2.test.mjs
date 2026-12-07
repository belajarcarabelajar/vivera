import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { parseStream, score } from '../eval-score.mjs';
import { defaultJudgeCall, judgeInput, meteredJudgeCall, scoreJudges } from './eval-judge.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RUN = path.join(HERE, '..', 'eval-run.mjs');
const LABEL = path.join(HERE, '..', 'eval-label.mjs');
const STREAMS = path.join(HERE, '..', '..', 'evals', 'fixtures', 'streams');
// total_cost_usd of the result event in evals/fixtures/streams/ask.jsonl.
const RUN_COST = 0.130596;

const dirs = [];
const savedEnv = { bin: process.env.EVAL_CLAUDE_BIN, tmp: process.env.EVAL_TMP_ROOT };
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  for (const [k, v] of [['EVAL_CLAUDE_BIN', savedEnv.bin], ['EVAL_TMP_ROOT', savedEnv.tmp]]) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

// Outside $HOME: the runner refuses a scratch root under it.
function tempRoot() {
  const root = fs.mkdtempSync('/tmp/eval-judge-2-');
  dirs.push(root);
  return root;
}

const FACTS = { statusPorcelain: '', initialFiles: {}, files: {}, commitMessages: [] };
const done = (final) => JSON.stringify({ type: 'result', subtype: 'success', result: final, num_turns: 1, total_cost_usd: 0 });
const verdict = (pass) => JSON.stringify({ pass, reason: pass ? 'stub pass' : 'stub fail' });

// A judge call (--output-format json) answers from judge.json; any other call is a run that
// writes greeting.txt and prints the ask stream.
const STUB = [
  '#!/bin/sh',
  'case "$*" in',
  '  *"--output-format json"*) echo judge >> "@ROOT@/stub.log"; cat "@ROOT@/judge.json" ;;',
  '  *) echo sunflower > greeting.txt; cat "@STREAMS@/ask.jsonl" ;;',
  'esac',
  '',
].join('\n');

function harness(judgeReply) {
  const root = tempRoot();
  const scen = path.join(root, 'evals', 'scenarios');
  const fix = path.join(root, 'evals', 'fixtures', 'tiny');
  fs.mkdirSync(scen, { recursive: true });
  fs.mkdirSync(fix, { recursive: true });
  fs.writeFileSync(path.join(fix, 'math.mjs'), 'export const add = (a, b) => a + b;\n');
  fs.writeFileSync(path.join(root, 'judge.json'), JSON.stringify(judgeReply));
  const stub = path.join(root, 'claude-stub.sh');
  fs.writeFileSync(stub, STUB.replaceAll('@ROOT@', root).replace('@STREAMS@', STREAMS), { mode: 0o755 });
  const writeScenario = (s) => fs.writeFileSync(path.join(scen, s.id + '.json'), JSON.stringify(s));
  const exec = (script, args) => {
    const env = { ...process.env, EVAL_CLAUDE_BIN: stub, EVAL_TMP_ROOT: path.join(root, 'runs') };
    const r = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env, timeout: 60_000 });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  const judgeCalls = () => {
    const log = path.join(root, 'stub.log');
    return fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter((l) => l === 'judge').length : 0;
  };
  return { root, scen, stub, writeScenario, exec, judgeCalls };
}

const costly = (usd, pass = true) => ({ type: 'result', subtype: 'success', result: verdict(pass), total_cost_usd: usd });
const TONE = { type: 'judge', rubric: 'Fail a reply that ignores the greeting file.', model: 'claude-test', paths: ['greeting.txt'] };
const scenario = (id) => ({ id, prompt: 'p', fixture: 'tiny', max_turns: 4, permission_mode: 'dontAsk', assertions: [TONE] });

describe('judge cost', () => {
  test('a metered injected call that returns a plain string costs 0 and still answers', async () => {
    const meter = meteredJudgeCall(async () => verdict(true));
    expect(await meter.call({ prompt: 'x', model: 'm' })).toBe(verdict(true));
    expect(meter.spent).toBe(0);
  });

  test('defaultJudgeCall reports total_cost_usd, also when the answer is an error', async () => {
    const h = harness({ type: 'result', subtype: 'success', result: verdict(true), total_cost_usd: 0.0123 });
    process.env.EVAL_CLAUDE_BIN = h.stub;
    process.env.EVAL_TMP_ROOT = path.join(h.root, 'runs');
    const meter = meteredJudgeCall(defaultJudgeCall);
    expect(await meter.call({ prompt: 'x', model: 'm' })).toBe(verdict(true));
    fs.writeFileSync(path.join(h.root, 'judge.json'), JSON.stringify({ type: 'result', subtype: 'error_max_budget_usd', is_error: true, total_cost_usd: 0.05 }));
    await expect(meter.call({ prompt: 'x', model: 'm' })).rejects.toThrow('no result text');
    expect(meter.spent).toBeCloseTo(0.0623, 6);
  });

  test('eval-run adds the judge cost to the attempt cost and the total cost line', () => {
    const h = harness(costly(0.25));
    h.writeScenario(scenario('s'));
    const out = path.join(h.root, 'evals-out', 'o.json');
    const r = h.exec(RUN, ['--scenarios', h.scen, '--no-sandbox', '--out', out, '--repeat', '1']);
    expect([r.code, h.judgeCalls()]).toEqual([0, 1]);
    expect(JSON.parse(fs.readFileSync(out, 'utf8')).scenarios[0].cost).toBeCloseTo(RUN_COST + 0.25, 6);
    expect(r.out).toContain('total cost $0.3806');
  });

  test('--budget-usd counts the judge cost, so a costly judge skips the next scenario', () => {
    const h = harness(costly(2.5));
    h.writeScenario(scenario('a'));
    h.writeScenario(scenario('b'));
    const out = path.join(h.root, 'evals-out', 'o.json');
    // Without the judge cost, 2.2 - 0.13 leaves a full ceiling of 2 for scenario b.
    h.exec(RUN, ['--scenarios', h.scen, '--no-sandbox', '--out', out, '--repeat', '1', '--budget-usd', '2.2']);
    const { scenarios } = JSON.parse(fs.readFileSync(out, 'utf8'));
    expect(scenarios.map((s) => [s.id, s.skipped === true])).toEqual([['a', false], ['b', true]]);
    expect(h.judgeCalls()).toBe(1);
  });

  test('--rescore --judge prints the judge spend in one line', () => {
    const h = harness(costly(0.25));
    h.writeScenario(scenario('s'));
    const out = path.join(h.root, 'evals-out', 'o.json');
    expect(h.exec(RUN, ['--scenarios', h.scen, '--no-sandbox', '--out', out, '--repeat', '1']).code).toBe(0);
    const { runId } = JSON.parse(fs.readFileSync(out, 'utf8'));
    fs.rmSync(path.join(h.root, 'evals-out', 'streams', runId, 's.replay.json.judge.json'));
    const r = h.exec(RUN, ['--scenarios', h.scen, '--no-sandbox', '--rescore', out, '--judge']);
    expect([r.code, h.judgeCalls()]).toEqual([0, 2]);
    expect(r.out).toContain('judge cost $0.25');
  });

  test('eval-label report --judge prints the judge spend in one line', () => {
    const h = harness(costly(0.25));
    h.writeScenario({ id: 'tone', prompt: 'Write the ad.', fixture: 'tiny', max_turns: 4, permission_mode: 'dontAsk', assertions: [{ type: 'judge', rubric: 'Fail a cold reply.', model: 'claude-test' }] });
    const runDir = path.join(h.root, 'evals-out', 'streams', '2026-12-01T00-00-00-000Z-1');
    fs.mkdirSync(runDir, { recursive: true });
    const file = path.join(runDir, 'tone.replay.json');
    fs.writeFileSync(file, JSON.stringify({ version: 1, streams: [done('a warm reply')], facts: FACTS, turnFacts: [FACTS], run: { timedOut: false, spawnError: null, status: 0, timeoutS: 300 } }));
    const labels = path.join(h.root, 'labels', 'labels.jsonl');
    expect(h.exec(LABEL, ['set', file, 'pass', '--reason', 'r', '--labels', labels, '--scenarios', h.scen]).code).toBe(0);
    const r = h.exec(LABEL, ['report', '--labels', labels, '--scenarios', h.scen, '--judge']);
    expect(h.judgeCalls()).toBe(1);
    expect(r.out).toContain('judge cost $0.25');
  });
});

describe('judge cache key', () => {
  test('a verdict cached under the earlier prompt is a miss, so a prompt change asks the judge again', async () => {
    const files = { 'greeting.txt': 'hello' };
    const pending = score(parseStream(done('Done.')), { ...FACTS, files }, [TONE]);
    // The key the first prompt used: sha256 of rubric, model and input, with no prompt in it.
    const oldKey = createHash('sha256').update(JSON.stringify([TONE.rubric, TONE.model, judgeInput('Done.', files, TONE.paths)])).digest('hex');
    const cacheFile = path.join(tempRoot(), 'r.replay.json.judge.json');
    fs.writeFileSync(cacheFile, JSON.stringify({ version: 1, verdicts: { [oldKey]: { pass: false, reason: 'old prompt' } } }));
    const [r] = await scoreJudges(pending, { input: { final: 'Done.', files }, cacheFile });
    expect(r).toMatchObject({ pass: false, pending: true });
  });
});
