// scripts/plan-writers-lock.test.mjs
//
// Sessions that sync issues or tick plans at the same moment all keep their change. Every test
// uses its own temporary files and a fake gh, and a barrier makes the syncs overlap for certain.

import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadConfig, saveConfig, saveRows } from './lib/plan-issues-store.mjs';

const SYNC = path.join(import.meta.dir, 'plan-issue-sync.mjs');
const MARK = path.join(import.meta.dir, 'plan-mark-done.mjs');
const LOCK = path.join(import.meta.dir, 'lib', 'registry-lock.mjs');
const PLANS = 'docs/code-plan/plans';

// Answers like gh. A create runs $ON_CREATE, then waits until $TOGETHER creates are in flight.
const GH = '#!/bin/sh\n' + [
  'case "$1 $2" in',
  '"issue list") echo "[]" ;;',
  '"issue create") cat > /dev/null; eval "$ON_CREATE"; touch "$BARRIER/$$"; n=0',
  '  while [ "$(ls "$BARRIER" | wc -l)" -lt "$TOGETHER" ] && [ $n -lt 400 ]; do sleep 0.05; n=$((n+1)); done',
  '  echo "https://github.com/u/r/issues/$$" ;;',
  'esac',
].join('\n') + '\n';

async function withDir(body) {
  const dir = mkdtempSync(path.join(tmpdir(), 'plan-writers-'));
  try {
    await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function start(args, env = {}) {
  const child = spawn(process.execPath, args, { env: { ...process.env, ...env } });
  let out = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => { out += d; });
  const done = new Promise((resolve) => child.on('close', (code) => resolve({ code, out })));
  return { child, done };
}

// A process stopped in the middle of a write: it holds the lock of `locked` until it is killed.
async function holder(dir, locked) {
  const script = path.join(dir, 'holder.mjs');
  writeFileSync(script, `import { writeSync } from 'node:fs';
import { withRegistryLock } from ${JSON.stringify(LOCK)};
withRegistryLock(${JSON.stringify(locked)}, () => {
  writeSync(1, 'held');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
});
`);
  const h = start([script]);
  const held = await Promise.race([h.done, new Promise((resolve) => h.child.stdout.once('data', (d) => resolve(String(d))))]);
  assert.equal(held, 'held');
  return h;
}

// Settles only after the holder is killed, or the write did not wait for the lock.
async function waitsFor(h, work) {
  const first = await Promise.race([work, new Promise((resolve) => setTimeout(resolve, 2000, 'waiting'))]);
  h.child.kill('SIGKILL');
  assert.equal(first, 'waiting', 'it wrote while another process held the lock');
  return work;
}

function syncFixture(dir, plans) {
  for (const d of ['.git', PLANS, 'barrier']) mkdirSync(path.join(dir, d), { recursive: true });
  const gh = path.join(dir, 'gh');
  writeFileSync(gh, GH, { mode: 0o755 });
  const config = path.join(dir, 'plan.issues.json');
  writeFileSync(config, JSON.stringify({ version: 1, projects: { p: 'u/r', other: 'u/other' }, issues: {} }));
  for (const id of plans) writeFileSync(path.join(dir, PLANS, `${id}.md`), `---\nplan_id: ${id}\nstatus: Draft\n---\n\n# Plan ${id}\n`);
  const sync = (id, { together = 1, onCreate = ':', project = 'p' } = {}) => start(
    [SYNC, path.join(dir, PLANS, `${id}.md`), '--config', config, '--repo-root', dir, '--project', project],
    { GH_BIN: gh, BARRIER: path.join(dir, 'barrier'), TOGETHER: String(together), ON_CREATE: onCreate },
  ).done;
  return { config, sync, read: () => JSON.parse(readFileSync(config, 'utf8')) };
}

test('six sessions that sync different plans at the same moment all keep their issue record', () => withDir(async (dir) => {
  const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
  const fx = syncFixture(dir, ids);
  const results = await Promise.all(ids.map((id) => fx.sync(id, { together: ids.length })));
  for (const r of results) assert.equal(r.code, 0, r.out);
  assert.deepEqual(Object.keys(fx.read().issues).sort(), ids.map((id) => `${PLANS}/${id}.md`));
}), 60000);

test('a project and a record added while a sync talks to GitHub are kept', () => withDir(async (dir) => {
  const fx = syncFixture(dir, ['a']);
  const edited = path.join(dir, 'edited.json');
  writeFileSync(edited, JSON.stringify({ version: 1, projects: { p: 'u/r', q: 'u/q' }, issues: { 'other.md': { number: 3 } } }));
  const r = await fx.sync('a', { onCreate: `cp '${edited}' '${fx.config}'` });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(fx.read().projects, { p: 'u/r', q: 'u/q' });
  assert.deepEqual(Object.keys(fx.read().issues).sort(), [`${PLANS}/a.md`, 'other.md']);
}), 60000);

test('two sessions that file an issue for the same plan: the first record stays, the second is told', () => withDir(async (dir) => {
  const fx = syncFixture(dir, ['a']);
  const results = await Promise.all([1, 2].map(() => fx.sync('a', { together: 2 })));
  assert.deepEqual(results.map((r) => r.code).sort(), [0, 1], results.map((r) => r.out).join('\n'));
  const number = (r) => r.out.match(/u\/r#(\d+)/)[1];
  const first = number(results.find((r) => r.code === 0));
  const told = results.find((r) => r.code === 1);
  assert.equal(String(fx.read().issues[`${PLANS}/a.md`].number), first);
  const own = readdirSync(path.join(dir, 'barrier')).find((n) => n !== first);
  assert.match(told.out, new RegExp(`u/r#${first}.*is kept.*close u/r#${own}`));
}), 60000);

test('two repositories with a plan at the same path: neither is told to close its own issue', () => withDir(async (dir) => {
  const fx = syncFixture(dir, ['a']);
  const results = await Promise.all(['p', 'other'].map((project) => fx.sync('a', { together: 2, project })));
  assert.deepEqual(results.map((r) => r.code).sort(), [0, 1], results.map((r) => r.out).join('\n'));
  const told = results.find((r) => r.code === 1).out;
  assert.match(told, /is kept; it is another repository's plan with the same path, so rename this plan file/);
  assert.doesNotMatch(told, /close/);
}), 60000);

test('a save waits for a running writer, and goes on when that writer is killed', () => withDir(async (dir) => {
  const fx = syncFixture(dir, ['a']);
  const r = await waitsFor(await holder(dir, fx.config), fx.sync('a'));
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(Object.keys(fx.read().issues), [`${PLANS}/a.md`]);
}), 60000);

test('a record from before the repo field is updated, not taken for the work of another session', () => withDir(async (dir) => {
  const file = path.join(dir, 'plan.issues.json');
  const before = { projects: { p: 'u/r' }, issues: { 'a.md': { number: 5, state: 'open' } } };
  saveConfig(before, file);
  const row = { number: 5, repo: 'u/r', state: 'closed' };
  assert.deepEqual(saveRows(before, { ...before, issues: { 'a.md': row } }, file), []);
  assert.deepEqual(loadConfig(file).issues, { 'a.md': row });
}));

test('a clash with an unknown number or repository still gets advice that fits', () => withDir(async (dir) => {
  const file = path.join(dir, 'plan.issues.json');
  const before = { projects: { p: 'u/r' }, issues: {} };
  const clash = (theirs, row) => {
    saveConfig({ ...before, issues: { 'a.md': theirs } }, file);
    return saveRows(before, { ...before, issues: { 'a.md': row } }, file).join();
  };
  assert.match(clash({ number: 7, repo: 'u/r' }, { number: null, repo: 'u/r' }), /recorded u\/r#7 .*close the issue this run filed if/);
  assert.match(clash({ number: 7 }, { number: 8, repo: 'u/r' }), /recorded #7 .*close u\/r#8 if/);
}));

test('a sync that cannot save says so', () => withDir(async (dir) => {
  const fx = syncFixture(dir, ['a']);
  mkdirSync(`${fx.config}.lock`);
  const r = await fx.sync('a');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /the records of this run are not in plan\.issues\.json.*The next run finds/s);
  assert.deepEqual(fx.read().issues, {});
}), 60000);

const IDS = Array.from({ length: 12 }, (_, i) => `T${i + 1}`);
function planFile(dir) {
  const file = path.join(dir, 'plan.md');
  writeFileSync(file, [
    '---', 'schema: ultra-plan/v1', 'plan_id: p', 'status: Approved', 'tasks:',
    ...IDS.flatMap((id) => [`  - id: ${id}`, '    depends_on: []']), '---', '',
    ...IDS.flatMap((id) => [`### Task ${id}: work`, '', '- [ ] Step 1: run it', '']),
  ].join('\n'));
  return file;
}
const openBoxes = (file) => readFileSync(file, 'utf8').split('\n').filter((l) => l.startsWith('- [ ]')).length;

test('twelve sessions that tick one plan at the same moment all keep their tick', () => withDir(async (dir) => {
  const env = { VIVERA_CLOSEOUT_STATE: path.join(dir, 'state') };
  for (let round = 0; round < 5; round++) {
    const file = planFile(dir);
    const results = await Promise.all(IDS.map((id) => start([MARK, file, '--task', id], env).done));
    for (const r of results) assert.equal(r.code, 0, r.out);
    assert.equal(openBoxes(file), 0, `round ${round}`);
  }
  // The lock file is not beside the plan, where another repository would see it as untracked.
  assert.deepEqual(readdirSync(dir).sort(), ['plan.md', 'plan.md.bak', 'state']);
}), 120000);

test('a tick waits for a running writer, and goes on when that writer is killed', () => withDir(async (dir) => {
  const state = path.join(dir, 'state');
  mkdirSync(state);
  const h = await holder(dir, path.join(state, 'plan-files'));
  const file = planFile(dir);
  const tick = start([MARK, file, '--task', 'T1'], { VIVERA_CLOSEOUT_STATE: state }).done;
  const r = await waitsFor(h, tick);
  assert.equal(r.code, 0, r.out);
  assert.equal(openBoxes(file), IDS.length - 1);
  assert.ok(existsSync(path.join(state, 'plan-files.lock')));
}), 60000);
