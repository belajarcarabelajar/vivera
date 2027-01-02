// scripts/registry-lock.test.mjs
//
// Two sessions that write the registry at the same moment both keep their entry, and a process
// that dies while it writes never blocks the next one. Each test uses its own temporary registry.

import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadRegistry } from './pr-registry.mjs';

const SCRIPT = path.join(import.meta.dir, 'pr-registry.mjs');

async function withDir(body) {
  const dir = mkdtempSync(path.join(tmpdir(), 'registry-lock-'));
  try {
    await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function start(...args) {
  const child = spawn(process.execPath, args);
  let out = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => { out += d; });
  const done = new Promise((resolve) => child.on('close', (code) => resolve({ code, out })));
  return { child, done };
}
const claim = (dir, file, session) => start(SCRIPT, 'claim', '--plan', 'p', '--session', session, '--repo', dir, '--registry', file);
const recorded = (file) => loadRegistry(file).sessions.map((s) => s.session).sort();

// A process stopped in the middle of a save: it holds the lock of `file` until it is killed.
async function holder(dir, file) {
  const script = path.join(dir, 'holder.mjs');
  writeFileSync(script, `import { writeSync } from 'node:fs';
import { withRegistryLock } from ${JSON.stringify(path.join(import.meta.dir, 'lib', 'registry-lock.mjs'))};
withRegistryLock(process.argv[2], () => {
  writeSync(1, 'held');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
});
`);
  const h = start(script, file);
  const first = await Promise.race([h.done, new Promise((resolve) => h.child.stdout.once('data', (d) => resolve(String(d))))]);
  assert.equal(first, 'held');
  return h;
}

async function claimTogether(dir, file, count) {
  const names = Array.from({ length: count }, (_, i) => `s${String(i).padStart(2, '0')}`);
  const results = await Promise.all(names.map((n) => claim(dir, file, n).done));
  for (const r of results) assert.equal(r.code, 0, r.out);
  assert.deepEqual(recorded(file), names);
}

test('four sessions that claim at the same moment all keep their entry', () => withDir(async (dir) => {
  for (let round = 0; round < 10; round++) await claimTogether(dir, path.join(dir, `r${round}.json`), 4);
}), 60000);

test('twenty sessions that claim at the same moment are all recorded, none refused', () => withDir(async (dir) => {
  await claimTogether(dir, path.join(dir, 'r.json'), 20);
}), 60000);

test('a claim waits for a running writer, and goes on when that writer is killed', () => withDir(async (dir) => {
  const file = path.join(dir, 'r.json');
  const h = await holder(dir, file);
  const c = claim(dir, file, 'w1');
  const first = await Promise.race([c.done, new Promise((resolve) => setTimeout(resolve, 2000, 'waiting'))]);
  h.child.kill('SIGKILL');
  assert.equal(first, 'waiting', 'the claim wrote while another process held the lock');
  const r = await c.done;
  assert.equal(r.code, 0, r.out);
  await h.done;
  assert.deepEqual(recorded(file), ['w1']);
  // The lock file is still there, left by a dead process, and blocks nobody.
  assert.deepEqual(readdirSync(dir).filter((f) => f.includes('.lock')), ['r.json.lock']);
  assert.equal((await claim(dir, file, 'w2').done).code, 0);
  assert.deepEqual(recorded(file), ['w1', 'w2']);
}), 60000);

test('a writer that never lets go is reported, and nothing is written', () => withDir(async (dir) => {
  const { withRegistryLock } = await import('./lib/registry-lock.mjs');
  const file = path.join(dir, 'r.json');
  assert.equal((await claim(dir, file, 'w1').done).code, 0);
  const before = readFileSync(file, 'utf8');
  const h = await holder(dir, file);
  let ran = false;
  try {
    assert.throws(() => withRegistryLock(file, () => { ran = true; }, { waitMs: 200 }), /nothing was written.*run the command again/s);
  } finally {
    h.child.kill('SIGKILL');
    await h.done;
  }
  assert.equal(ran, false);
  assert.equal(readFileSync(file, 'utf8'), before);
}), 60000);

// SQLite opens such a file read-only and then locks nothing. Root may write it anyway.
test.skipIf(process.getuid?.() === 0)('a lock file this user may not write is refused, not ignored', () => withDir(async (dir) => {
  const file = path.join(dir, 'r.json');
  writeFileSync(`${file}.lock`, '');
  chmodSync(`${file}.lock`, 0o444);
  const r = await claim(dir, file, 'w1').done;
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /cannot lock .*r\.json\.lock: .*permission denied.*; nothing was written, make it an empty file/);
  assert.ok(!existsSync(file));
}));

test('a folder in the place of the lock file is refused, without advice to try again', () => withDir(async (dir) => {
  const file = path.join(dir, 'r.json');
  mkdirSync(`${file}.lock`);
  const r = await claim(dir, file, 'w1').done;
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /cannot lock .*; nothing was written, make it an empty file/);
  assert.ok(!existsSync(file));
}));

test('the lock is released when the work inside it throws', () => withDir(async (dir) => {
  const { withRegistryLock } = await import('./lib/registry-lock.mjs');
  const file = path.join(dir, 'r.json');
  assert.throws(() => withRegistryLock(file, () => { throw new Error('boom'); }), /boom/);
  assert.equal(withRegistryLock(file, () => 'free', { waitMs: 200 }), 'free');
}));
