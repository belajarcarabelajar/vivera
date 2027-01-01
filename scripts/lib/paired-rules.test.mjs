// scripts/lib/paired-rules.test.mjs
//
// The rules file of a paired test, on a small repository: what the lock writes, and every state
// in which a run is refused.

import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RefusedError } from './eval-hooks.mjs';
import { checkLocked, loadRules, lockRules, plannedPairs } from './paired-rules.mjs';

const roots = [];
afterEach(() => {
  for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true });
});

const RULES = 'evals/paired/RULES.json';

function put(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function commit(repo) {
  for (const args of [['add', '-A'], ['commit', '-q', '-m', 'x']]) {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' });
    expect({ args, status: r.status, err: r.stderr }).toEqual({ args, status: 0, err: '' });
  }
}

function setupRepo() {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'paired-rules-'));
  roots.push(repo);
  put(path.join(repo, '.gitignore'), 'docs/code-plan/\n');
  for (const id of ['alpha', 'beta']) {
    const task = path.join(repo, 'evals/paired', id);
    put(path.join(task, 'task.json'), JSON.stringify({ id, summary: 's', prompt: 'fix add', core: ['adds'], edge: ['keeps zero'] }));
    put(path.join(task, 'start/add.mjs'), 'export const add = (a, b) => a - b;\n');
    put(path.join(task, 'hidden/add.test.mjs'), '// hidden\n');
  }
  spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  commit(repo);
  return repo;
}

const lock = (repo, change = {}) => lockRules(repo, { model: 'm-1', repeats: 2, perRunUsd: 6, totalUsd: 230, ...change });
const start = (repo) => () => checkLocked(repo, loadRules(repo));
function lockedRepo() {
  const repo = setupRepo();
  lock(repo);
  commit(repo);
  return repo;
}
function expectRefused(fn, why) {
  expect(fn).toThrow(RefusedError);
  expect(fn).toThrow(why);
}

describe('the lock', () => {
  test('writes the model, the caps, the analysis and one hash per task', () => {
    const repo = setupRepo();
    lock(repo);
    const { tasks, ...rules } = JSON.parse(fs.readFileSync(path.join(repo, RULES), 'utf8'));
    expect(rules).toEqual({ model: 'm-1', repeats: 2, arms: ['plain', 'vivera'], per_run_usd: 6, total_usd: 230, primary: 'solved', interval: 't-95' });
    expect(Object.keys(tasks)).toEqual(['alpha', 'beta']);
    for (const sha of Object.values(tasks)) expect(sha).toMatch(/^[0-9a-f]{64}$/);
  });

  for (const [name, change] of [['no repeats', { repeats: 0 }], ['a cap that is not a number', { totalUsd: NaN }]]) {
    test(`is refused with ${name} and writes nothing`, () => {
      const repo = setupRepo();
      expectRefused(() => lock(repo, change), 'rules: ');
      expect(fs.existsSync(path.join(repo, RULES))).toBe(false);
    });
  }

  for (const rel of ['start/.claude/settings.json', 'start/.mcp.json', 'start/hidden/a.mjs']) {
    test(`is refused when a task ships ${rel}`, () => {
      const repo = setupRepo();
      put(path.join(repo, 'evals/paired/beta', rel), '{}');
      expectRefused(() => lock(repo), 'is not allowed');
    });
  }
});

describe('a start', () => {
  test('is accepted on committed rules and unchanged tasks', () => {
    expect(start(lockedRepo())).not.toThrow();
  });

  test('is refused while the rules are absent', () => expectRefused(start(setupRepo()), 'RULES.json is absent'));

  test('is refused while the rules are not committed', () => {
    const repo = setupRepo();
    lock(repo);
    expectRefused(start(repo), 'is not committed');
  });

  test('is refused when the committed rules were edited', () => {
    const repo = lockedRepo();
    const file = path.join(repo, RULES);
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"repeats": 2', '"repeats": 3'));
    expectRefused(start(repo), 'changed since its commit');
  });

  test('is refused on rules that name another interval', () => {
    const repo = lockedRepo();
    const file = path.join(repo, RULES);
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('t-95', 'bootstrap'));
    commit(repo);
    expectRefused(start(repo), 'interval differ');
  });

  for (const rel of ['task.json', 'start/new.mjs', 'hidden/add.test.mjs']) {
    test(`is refused when ${rel} of a task changed after the lock, even when committed`, () => {
      const repo = lockedRepo();
      fs.appendFileSync(path.join(repo, 'evals/paired/beta', rel), '\n');
      commit(repo);
      expectRefused(start(repo), 'task beta changed');
    });
  }

  test('is refused when results from other rules exist', () => {
    const repo = lockedRepo();
    put(path.join(repo, 'docs/code-plan/evals/paired/0123456789abcdef/results.jsonl'), '{}\n');
    expectRefused(start(repo), 'results from other rules');
  });
});

test('the arm that goes first alternates between tasks and between rounds', () => {
  const pairs = plannedPairs(loadRules(lockedRepo())).map((p) => [p.repeat, p.task.id, p.arms[0]]);
  expect(pairs).toEqual([[1, 'alpha', 'plain'], [1, 'beta', 'vivera'], [2, 'alpha', 'vivera'], [2, 'beta', 'plain']]);
});
