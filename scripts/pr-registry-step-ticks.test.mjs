// scripts/pr-registry-step-ticks.test.mjs
//
// The tick gate: `claim` records how many plan task steps were ticked, and
// `state <s> verified` refuses a session that ticked none since, unless
// `--no-step-ticks <reason>` says why. A Snipset plan (2026-12-03) stayed at
// 0/24 through five merged wave sessions and was ticked only at closeout, so the
// progress meter read 0% the whole run. Runs the CLI against a real bare origin.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadRegistry } from './pr-registry.mjs';
import { front } from './lib/plan-closeout-fixtures.mjs';

const SCRIPT = path.join(path.dirname(new URL(import.meta.url).pathname), 'pr-registry.mjs');
const GIT_ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com',
  VIVERA_WORKTREE_ROOT: '',
};
const REL = path.join('docs', 'code-plan', 'plans', 'p.md');

function git(cwd, ...args) {
  const r = Bun.spawnSync(['git', '-C', cwd, ...args], { env: { ...process.env, ...GIT_ENV } });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.toString().trim();
}

function cli(...args) {
  const r = Bun.spawnSync(['bun', SCRIPT, ...args], { env: { ...process.env, ...GIT_ENV } });
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
}

// Two tasks, three steps; `ticked` of them checked.
const plan = (ticked = 0) => {
  const box = (i) => (i < ticked ? '[x]' : '[ ]');
  return [
    ...front(['T1', 'T2'], 'Approved'), '', '# Demo', '',
    '### Task T1: first', `- ${box(0)} Step 1 write the test`, `- ${box(1)} Step 2 run it`, '',
    '### Task T2: second', `- ${box(2)} Step 1 ship`, '',
  ].join('\n');
};

// origin/main holds the plan at 0/3 (or no plan); the session worktree holds the copy the session edits.
function fixture({ planOnMain = true } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'pr-registry-ticks-'));
  const origin = path.join(dir, 'origin.git');
  const seed = path.join(dir, 'seed');
  const repo = path.join(dir, 'repo');
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  git(dir, 'init', '-q', '-b', 'main', seed);
  writeFileSync(path.join(seed, 'a.txt'), 'a\n');
  if (planOnMain) {
    mkdirSync(path.join(seed, path.dirname(REL)), { recursive: true });
    writeFileSync(path.join(seed, REL), plan(0));
  }
  git(seed, 'add', '.');
  git(seed, 'commit', '-q', '-m', 'seed');
  git(seed, 'push', '-q', origin, 'main');
  git(dir, 'clone', '-q', origin, repo);
  const registry = path.join(dir, 'pr.registry.json');
  const worktree = path.join(dir, 'repo-wt', 'w1');
  const r = cli('claim', '--plan', 'p', '--session', 'w1', '--repo', repo, '--registry', registry);
  if (r.code !== 0) throw new Error(r.out + r.err);
  const edit = (ticked) => {
    mkdirSync(path.join(worktree, path.dirname(REL)), { recursive: true });
    writeFileSync(path.join(worktree, REL), plan(ticked));
  };
  const session = () => loadRegistry(registry).sessions.find((s) => s.session === 'w1');
  const state = (...args) => cli('state', 'w1', ...args, '--registry', registry);
  return { registry, edit, session, state, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('claim records the ticked task steps of the plan on origin/main', () => {
  const f = fixture();
  try {
    assert.deepEqual(f.session().steps_at_claim, { done: 0, total: 3 });
  } finally { f.cleanup(); }
});

test('verified is refused when the session ticked no task step since claim', () => {
  const f = fixture();
  try {
    f.edit(0);
    const r = f.state('verified');
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.err, /ticked no plan task step since claim \(0\/3 at claim, 0\/3 now/);
    assert.match(r.err, /Step 1 write the test/);
    assert.match(r.err, /plan-mark-done/);
    assert.match(r.err, /--no-step-ticks/);
    assert.equal(f.session().state, 'isolated');
  } finally { f.cleanup(); }
});

test('verified passes once a task step is ticked in the session worktree', () => {
  const f = fixture();
  try {
    f.edit(1);
    const r = f.state('verified');
    assert.equal(r.code, 0, r.out + r.err);
    assert.equal(f.session().state, 'verified');
  } finally { f.cleanup(); }
});

test('--no-step-ticks lets a session with no task steps through and records why', () => {
  const f = fixture();
  try {
    f.edit(0);
    const r = f.state('verified', '--no-step-ticks', 'hotfix outside the task list');
    assert.equal(r.code, 0, r.out + r.err);
    assert.equal(f.session().state, 'verified');
    assert.equal(f.session().no_step_ticks, 'hotfix outside the task list');
  } finally { f.cleanup(); }
});

test('a session claimed with no plan on origin/main records nothing and is not gated', () => {
  const f = fixture({ planOnMain: false });
  try {
    assert.equal(f.session().steps_at_claim, undefined);
    assert.equal(f.state('verified').code, 0);
  } finally { f.cleanup(); }
});

test('merged warns, without refusing, when the ticks are gone again', () => {
  const f = fixture();
  try {
    f.edit(1);
    assert.equal(f.state('verified').code, 0);
    assert.equal(cli('pr', 'w1', '--number', '5', '--registry', f.registry).code, 0);
    f.edit(0);
    const r = f.state('merged');
    assert.equal(r.code, 0, r.out + r.err);
    assert.match(r.err, /warning: "w1" merged but ticked no plan task step since claim/);
    assert.equal(f.session().state, 'merged');
  } finally { f.cleanup(); }
});

test('merged prints no tick warning for a session that ticked a step', () => {
  const f = fixture();
  try {
    f.edit(2);
    assert.equal(f.state('verified').code, 0);
    assert.equal(cli('pr', 'w1', '--number', '5', '--registry', f.registry).code, 0);
    const r = f.state('merged');
    assert.equal(r.code, 0, r.out + r.err);
    assert.doesNotMatch(r.err, /ticked no plan task step/);
  } finally { f.cleanup(); }
});
