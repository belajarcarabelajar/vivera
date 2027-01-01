import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { costTargetRows, costTargets } from './pr-cost-target.mjs';
import { summarize } from '../session-metrics.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'session-metrics.mjs');
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_CEILING_DIRECTORIES: os.tmpdir() };
const TS = '2026-10-10T00:00:00Z';
const MERGED = { session: 'alpha', repo: '/x/vivera', pr: 1, state: 'merged', merged_at: '2026-10-11T00:00:00Z' };
const values = (costUsdPerMergedPr, subagentsPerMain, startupPrefixShare) => ({ costUsdPerMergedPr, subagentsPerMain, startupPrefixShare });

const dirs = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('cost targets', () => {
  test('the values measured for 2026-12-20 to 2027-01-02 are over every target', () => {
    const targets = costTargets(values(11.65, 39.3, 0.516));
    expect(targets).toEqual({
      costUsdPerMergedPr: { value: 11.65, target: 8, status: 'over' },
      subagentsPerMain: { value: 39.3, target: 15, status: 'over' },
      startupPrefixShare: { value: 0.516, target: 0.4, status: 'over' },
    });
    expect(costTargetRows(targets)).toEqual([
      ['target: USD per merged PR', '8, over by 3.65'],
      ['target: subagents per main session', '15, over by 24.3'],
      ['target: startup-prefix share of subagents', '0.4, over by 0.116'],
    ]);
  });

  test('a value equal to its target is within', () => {
    const targets = costTargets(values(8, 15, 0.4));
    expect(Object.values(targets).map((t) => t.status)).toEqual(['within', 'within', 'within']);
    expect(costTargetRows(targets).map(([, v]) => v)).toEqual(['8, within', '15, within', '0.4, within']);
  });

  test('zero is a measured value, so it is within', () => {
    const targets = costTargets(values(0, 0, 0));
    expect(targets.subagentsPerMain).toEqual({ value: 0, target: 15, status: 'within' });
    expect(costTargetRows(targets).map(([, v]) => v)).toEqual(['8, within', '15, within', '0.4, within']);
  });

  test('null is unknown, never within, and its row has no value', () => {
    const targets = costTargets(values(null, null, null));
    expect(targets.costUsdPerMergedPr).toEqual({ value: null, target: 8, status: 'unknown' });
    expect(Object.values(targets).map((t) => t.status)).toEqual(['unknown', 'unknown', 'unknown']);
    expect(costTargetRows(targets).map(([, v]) => v)).toEqual([null, null, null]);
  });
});

describe('summarize', () => {
  const call = (id, input) => ({ id, model: 'claude-opus-5-5', usage: { input_tokens: input }, tools: [], skills: [] });
  const main = { file: '/p/a.jsonl', calls: [call('m1', 1000)], firstTs: TS, sessionLinks: new Set(['alpha']) };
  const sum = (mains, subs, registry) => summarize({ mains, subs, registry, fixes: null, window: {}, repo: '/x/vivera' });

  test('holds the PR cost, subagent count and prefix share against their targets', () => {
    const sub = { file: '/p/a/subagents/agent-1.jsonl', calls: [call('s1', 1000), call('s2', 4000)], firstTs: TS };
    // 6000 input tokens at 4 USD per million; the prefix is 1000 of 1000 plus 1000 of 4000.
    expect(sum([main], [sub], { sessions: [MERGED] }).targets).toEqual({
      costUsdPerMergedPr: { value: 0.024, target: 8, status: 'within' },
      subagentsPerMain: { value: 1, target: 15, status: 'within' },
      startupPrefixShare: { value: 0.4, target: 0.4, status: 'within' },
    });
  });

  test('a session without subagents is within the count target and has an unknown share', () => {
    const { targets } = sum([main], [], null);
    expect(targets.costUsdPerMergedPr.status).toBe('unknown');
    expect(targets.subagentsPerMain).toEqual({ value: 0, target: 15, status: 'within' });
    expect(targets.startupPrefixShare).toEqual({ value: null, target: 0.4, status: 'unknown' });
  });

  test('a cost that leaves unpriced calls out is unknown, unless it is already over', () => {
    const withUnpriced = (input) => ({ ...main, calls: [call('m1', input), { ...call('m2', 1000), model: 'model-without-a-price' }] });
    const status = (input) => sum([withUnpriced(input)], [], { sessions: [MERGED] }).targets.costUsdPerMergedPr;
    expect(status(1000)).toEqual({ value: 0.004, target: 8, status: 'unknown' });
    expect(status(2500000)).toEqual({ value: 10, target: 8, status: 'over' });
  });

  test('no sessions at all leaves every target unknown', () => {
    expect(Object.values(sum([], [], null).targets).map((t) => t.status)).toEqual(['unknown', 'unknown', 'unknown']);
  });
});

test('the CLI prints the target rows, puts targets in --json, and exits 0 when over', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-cost-target-'));
  dirs.push(root);
  const proj = path.join(root, 'projects');
  const subDir = path.join(proj, 'a', 'subagents');
  fs.mkdirSync(subDir, { recursive: true });
  const write = (file, id, input, content) => fs.writeFileSync(file, `${JSON.stringify({
    type: 'assistant', timestamp: TS, message: { id, model: 'claude-opus-5-5', usage: { input_tokens: input }, content },
  })}\n`);
  // 2.5 million input tokens at 4 USD per million is 10 USD. Subagents without tokens have no prefix share.
  write(path.join(proj, 'a.jsonl'), 'm1', 2500000, [
    { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'bun scripts/pr-registry.mjs claim --plan x --session alpha' } },
  ]);
  for (let i = 0; i < 16; i++) write(path.join(subDir, `agent-${i}.jsonl`), `s${i}`, 0, []);
  const registry = path.join(root, 'pr.registry.json');
  fs.writeFileSync(registry, JSON.stringify({ version: 1, sessions: [MERGED] }));
  const run = (...args) => spawnSync(process.execPath, [SCRIPT, '--repo', root, '--projects-dir', proj, '--registry', registry, ...args], { cwd: root, env: ENV, encoding: 'utf8' });

  const text = run();
  expect(text.stdout).toMatch(/\ntarget: USD per merged PR\s+8, over by 2\n/);
  expect(text.stdout).toMatch(/\ntarget: subagents per main session\s+15, over by 1\n/);
  expect(text.stdout).toMatch(/\ntarget: startup-prefix share of subagents\s+n\/a\n/);
  expect(text.status).toBe(0);
  const json = run('--json');
  expect(JSON.parse(json.stdout).targets).toEqual({
    costUsdPerMergedPr: { value: 10, target: 8, status: 'over' },
    subagentsPerMain: { value: 16, target: 15, status: 'over' },
    startupPrefixShare: { value: null, target: 0.4, status: 'unknown' },
  });
  expect(json.status).toBe(0);
});
