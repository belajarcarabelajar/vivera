import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { rescoreReport } from './eval-rescore.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, '..', 'eval-run.mjs');
const STREAMS = path.join(HERE, '..', '..', 'evals', 'fixtures', 'streams');
const ASK = fs.readFileSync(path.join(STREAMS, 'ask.jsonl'), 'utf8');

const dirs = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

// Outside $HOME: the runner refuses a scratch root under it.
function tempRoot() {
  const root = fs.mkdtempSync('/tmp/eval-rescore-');
  dirs.push(root);
  return root;
}

const CLEAN = { statusPorcelain: '', initialFiles: {}, files: {}, commitMessages: [] };
const CHANGED = { ...CLEAN, statusPorcelain: '?? greeting.txt' };
const RUN_OK = { timedOut: false, spawnError: null, status: 0 };

function replay(dir, name, data) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${name}.replay.json`), JSON.stringify({ version: 1, run: RUN_OK, ...data }));
}

describe('rescoreReport', () => {
  const scenario = (assertions, extra = {}) => new Map([['s', { id: 's', fixture: 'tiny', prompt: 'p', assertions, ...extra }]]);

  test('reports no flip when today\'s assertions give the saved verdicts', () => {
    const dir = tempRoot();
    replay(dir, 's', { streams: [ASK], facts: CHANGED, turnFacts: [CHANGED] });
    const r = rescoreReport({ report: { scenarios: [{ id: 's', pass: true, attempts: 1 }] }, scenarios: scenario([{ type: 'fixture_changed' }]), streamsDir: dir });
    expect(r.flips).toBe(0);
    expect(r.lines).toEqual(['s  PASS (1/1), as saved']);
  });

  test('reports a flip when a changed assertion fails the saved run, with the first failure', () => {
    const dir = tempRoot();
    replay(dir, 's', { streams: [ASK], facts: CHANGED, turnFacts: [CHANGED] });
    const r = rescoreReport({ report: { scenarios: [{ id: 's', pass: true, attempts: 1 }] }, scenarios: scenario([{ type: 'fixture_unchanged' }]), streamsDir: dir });
    expect(r.flips).toBe(1);
    expect(r.lines[0]).toMatch(/^flip: s PASS -> FAIL \(0\/1\); first failure: fixture_unchanged: 1 changed path/);
  });

  test('takes the majority over every saved attempt, as the runner does', () => {
    const dir = tempRoot();
    replay(dir, 's', { streams: [ASK], facts: CHANGED, turnFacts: [CHANGED] });
    replay(dir, 's-2', { streams: [ASK], facts: CLEAN, turnFacts: [CLEAN] });
    replay(dir, 's-3', { streams: [ASK], facts: CLEAN, turnFacts: [CLEAN] });
    const r = rescoreReport({ report: { scenarios: [{ id: 's', pass: true, attempts: 3 }] }, scenarios: scenario([{ type: 'fixture_changed' }]), streamsDir: dir });
    expect(r.lines[0]).toMatch(/^flip: s PASS -> FAIL \(1\/3\)/);
  });

  test('scores each turn on its own stream and facts', () => {
    const dir = tempRoot();
    replay(dir, 's', { streams: ['', ASK], facts: CLEAN, turnFacts: [CLEAN, CLEAN] });
    const turns = [{ prompt: 'a' }, { prompt: 'b', assertions: [{ type: 'final_options', min: 2 }] }];
    const r = rescoreReport({ report: { scenarios: [{ id: 's', pass: false, attempts: 1 }] }, scenarios: scenario([], { prompt: undefined, turns }), streamsDir: dir });
    // Turn 1 has no result event, so the run check fails it as the runner would.
    expect(r.lines[0]).toBe('s  FAIL (0/1), as saved');
  });

  test('names a record whose replay file is missing, and one whose scenario is gone', () => {
    const dir = tempRoot();
    const r = rescoreReport({ report: { scenarios: [{ id: 's', pass: true, attempts: 1 }, { id: 'gone', pass: true, attempts: 1 }, { id: 'x', skipped: true }] }, scenarios: scenario([{ type: 'fixture_changed' }]), streamsDir: dir });
    expect(r.lines).toEqual(['no replay: s (an attempt has no replay file: run before replay files, a refused fixture, or pruned)', 'gone: gone (no such scenario now)']);
    expect(r.flips).toBe(0);
  });

  test('re-scores only the records --only names, without calling the others gone', () => {
    const dir = tempRoot();
    replay(dir, 's', { streams: [ASK], facts: CHANGED, turnFacts: [CHANGED] });
    const all = new Map([['s', { id: 's', fixture: 'tiny', prompt: 'p', assertions: [{ type: 'fixture_changed' }] }], ['t', { id: 't', fixture: 'tiny', prompt: 'p', assertions: [] }]]);
    const r = rescoreReport({ report: { scenarios: [{ id: 's', pass: true, attempts: 1 }, { id: 't', pass: true, attempts: 1 }] }, scenarios: all, streamsDir: dir, only: ['s'] });
    expect(r.lines).toEqual(['s  PASS (1/1), as saved']);
  });

  test('reports a timeout with the limit the original run had', () => {
    const dir = tempRoot();
    replay(dir, 's', { streams: [ASK], facts: CHANGED, turnFacts: [CHANGED], run: { timedOut: true, spawnError: null, status: null, timeoutS: 7 } });
    const r = rescoreReport({ report: { scenarios: [{ id: 's', pass: true, attempts: 1 }] }, scenarios: new Map([['s', { id: 's', fixture: 'tiny', prompt: 'p', assertions: [{ type: 'fixture_changed' }] }]]), streamsDir: dir });
    expect(r.lines[0]).toContain('first failure: run: timed out after 7 s');
  });

  test('notes when the scenario changed since the run', () => {
    const dir = tempRoot();
    replay(dir, 's', { streams: [ASK], facts: CHANGED, turnFacts: [CHANGED] });
    const r = rescoreReport({ report: { scenarios: [{ id: 's', pass: true, attempts: 1, scenario_sha: 'old' }] }, scenarios: scenario([{ type: 'fixture_changed' }]), streamsDir: dir, shaOf: () => 'new' });
    expect(r.lines[0]).toBe('s  PASS (1/1), as saved (scenario changed since the run)');
  });
});

// The stub writes a file and logs each call, so a rescore that started claude would show in the log.
const STUB = `#!/bin/sh
echo run >> "@ROOT@/stub.log"
echo hello > greeting.txt
cat "@STREAMS@/ask.jsonl"
`;

describe('eval-run --rescore', () => {
  function setup() {
    const root = tempRoot();
    const fix = path.join(root, 'evals', 'fixtures', 'tiny');
    const scen = path.join(root, 'evals', 'scenarios');
    fs.mkdirSync(fix, { recursive: true });
    fs.mkdirSync(scen, { recursive: true });
    fs.writeFileSync(path.join(fix, 'math.mjs'), 'export const add = (a, b) => a + b;\n');
    const write = (assertions) => fs.writeFileSync(path.join(scen, 's.json'), JSON.stringify({ id: 's', prompt: 'p', fixture: 'tiny', max_turns: 4, permission_mode: 'dontAsk', assertions }));
    write([{ type: 'fixture_changed' }]);
    const stub = path.join(root, 'claude-stub.sh');
    fs.writeFileSync(stub, STUB.replace('@ROOT@', root).replace('@STREAMS@', STREAMS), { mode: 0o755 });
    const run = (...args) => {
      const env = { ...process.env, EVAL_CLAUDE_BIN: stub, EVAL_TMP_ROOT: path.join(root, 'runs') };
      const r = spawnSync(process.execPath, [SCRIPT, '--scenarios', scen, '--no-sandbox', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env, timeout: 60_000 });
      return { code: r.status, out: r.stdout + r.stderr };
    };
    const calls = () => fs.readFileSync(path.join(root, 'stub.log'), 'utf8').trim().split('\n').length;
    return { root, write, run, calls, out: path.join(root, 'evals-out', 'o.json') };
  }

  test('every attempt leaves a replay file beside the out file, passing ones too', () => {
    const ctx = setup();
    expect(ctx.run('--out', ctx.out, '--repeat', '3', '--no-early-stop').code).toBe(0);
    const { runId } = JSON.parse(fs.readFileSync(ctx.out, 'utf8'));
    const files = fs.readdirSync(path.join(path.dirname(ctx.out), 'streams', runId)).sort();
    expect(files).toEqual(['s-2.replay.json', 's-3.replay.json', 's.replay.json']);
  });

  test('re-scores a saved run without starting claude, and exits 1 on a flip', () => {
    const ctx = setup();
    expect(ctx.run('--out', ctx.out, '--repeat', '1').code).toBe(0);
    const before = ctx.calls();
    const same = ctx.run('--rescore', ctx.out);
    expect([same.code, same.out]).toEqual([0, expect.stringContaining('s  PASS (1/1), as saved')]);
    ctx.write([{ type: 'fixture_unchanged' }]);
    const flipped = ctx.run('--rescore', ctx.out);
    expect(flipped.code).toBe(1);
    expect(flipped.out).toContain('flip: s PASS -> FAIL (0/1)');
    expect(flipped.out).toContain('(scenario changed since the run)');
    expect(ctx.calls()).toBe(before);
  });

  test('refuses an out file it cannot read with a usage error', () => {
    const ctx = setup();
    const r = ctx.run('--rescore', path.join(ctx.root, 'missing.json'));
    expect(r.code).toBe(2);
    expect(r.out).toContain('cannot read');
  });
});
