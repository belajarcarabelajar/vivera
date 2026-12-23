// scripts/pr-registry-extra-reconcile.test.mjs
//
// The extra pull requests of a session in `reconcile`: read, recorded, and never a
// reason to move the session or its worktree.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { applyExtras } from './lib/registry-extra.mjs';
import { reconcile } from './lib/registry-sync.mjs';
import { AT, extra, fixture, git, using } from './lib/registry-extra-test-helpers.mjs';

const FIELDS = '-R acme/widgets --json state,mergedAt,closedAt,headRefName';
const OPEN = (headRefName) => ({ state: 'OPEN', mergedAt: null, closedAt: null, headRefName });
const MERGED = (headRefName) => ({ state: 'MERGED', mergedAt: '2026-10-10T01:00:00Z', closedAt: '2026-10-10T01:00:00Z', headRefName });
const CLOSED = (headRefName) => ({ state: 'CLOSED', mergedAt: null, closedAt: '2026-10-12T03:00:00Z', headRefName });

function reconcileFixture(rows, answers) {
  const f = fixture(rows, answers);
  git(f.dir, 'init', '-q', '-b', 'main', f.repo);
  git(f.repo, 'remote', 'add', 'origin', 'git@github.com:acme/widgets.git');
  // In-process, so the worktree cleanup can be counted instead of run.
  const runIn = () => {
    const saved = { PATH: process.env.PATH, log: console.log };
    const cleaned = [];
    process.env.PATH = `${path.dirname(f.log)}/bin:${saved.PATH}`;
    console.log = () => {};
    try {
      const code = reconcile({
        registryPath: f.file, rootDir: f.dir, flags: {},
        verdict: () => ({ lines: [] }),
        cleanup: ({ worktree }) => { cleaned.push(path.basename(worktree)); return { lines: [] }; },
      });
      return { code, cleaned };
    } finally {
      process.env.PATH = saved.PATH;
      console.log = saved.log;
    }
  };
  return { ...f, runIn };
}

test('reconcile records each open extra of a live session with the GitHub time', () => {
  const rows = [{ session: 'w1', state: 'open', pr: 12, extra_prs: [extra(15, 'b'), extra(16, 'c'), extra(17, 'd'), extra(18, 'e', { state: 'merged', merged_at: AT })] }];
  using(reconcileFixture(rows, { 12: OPEN('p/w1'), 15: MERGED('b'), 16: CLOSED('c'), 17: OPEN('d') }), (f) => {
    const r = f.cli('reconcile');
    assert.equal(r.code, 0, r.out + r.err);
    const s = f.session();
    assert.deepEqual([s.pr, s.state, s.merged_at], [12, 'open', undefined]);
    assert.deepEqual(s.extra_prs, [
      extra(15, 'b', { state: 'merged', merged_at: '2026-10-10T01:00:00Z' }),
      extra(16, 'c', { state: 'closed', closed_at: '2026-10-12T03:00:00Z' }),
      extra(17, 'd'),
      extra(18, 'e', { state: 'merged', merged_at: AT }),
    ]);
    assert.deepEqual(f.calls(), [12, 15, 16, 17].map((n) => `pr view ${n} ${FIELDS}`));
    assert.match(r.out, /^merged w1 extra \(PR #15 on acme\/widgets\) at 2026-10-10T01:00:00Z$/m);
    assert.match(r.out, /^reconciled 1: merged 0, closed 0, stale 0, stale-closed 0, skipped 0; extra PRs: read 3, merged 1, closed 1$/m);
  });
});

test('reconcile reads the open extra of a merged session and keeps the session and its worktree', () => {
  const rows = [{ session: 'w1', state: 'merged', pr: 12, merged_at: AT, extra_prs: [extra(15, 'b')] }];
  using(reconcileFixture(rows, { 15: MERGED('b') }), (f) => {
    mkdirSync(path.join(f.dir, 'wt', 'w1'), { recursive: true });
    const r = f.runIn();
    assert.deepEqual(r, { code: 0, cleaned: [] });
    assert.deepEqual(f.calls(), [`pr view 15 ${FIELDS}`]);
    assert.deepEqual([f.session().state, f.session().merged_at, f.session().extra_prs[0].state], ['merged', AT, 'merged']);
  });
});

test('reconcile records an extra that outlives a closed main PR', () => {
  const rows = [{ session: 'w1', state: 'closed', pr: 12, closed_at: AT, extra_prs: [extra(15, 'b')] }];
  using(reconcileFixture(rows, { 15: MERGED('b') }), (f) => {
    assert.deepEqual(f.runIn(), { code: 0, cleaned: [] });
    assert.deepEqual(f.calls(), [`pr view 15 ${FIELDS}`]);
    assert.deepEqual([f.session().state, f.session().closed_at, f.session().extra_prs[0].state], ['closed', AT, 'merged']);
  });
});

test('reconcile never cleans the worktree of an open session because its extra merged', () => {
  const rows = [
    { session: 'w1', state: 'open', pr: 12, extra_prs: [extra(15, 'b')] },
    { session: 'w2', state: 'open', pr: 20, extra_prs: [extra(21, 'c')] },
  ];
  using(reconcileFixture(rows, { 12: OPEN('p/w1'), 15: MERGED('b'), 20: MERGED('p/w2'), 21: MERGED('c') }), (f) => {
    for (const s of ['w1', 'w2']) mkdirSync(path.join(f.dir, 'wt', s), { recursive: true });
    assert.deepEqual(f.runIn(), { code: 0, cleaned: ['w2'] });
    assert.deepEqual([f.session('w2').state, f.session('w2').extra_prs[0].state], ['merged', 'merged']);
  });
});

test('reconcile skips an extra on another head branch or with a failed read, by number, and exits 1', () => {
  const rows = [{ session: 'w1', state: 'merged', pr: 12, extra_prs: [extra(15, 'b'), extra(16, 'c')] }];
  using(reconcileFixture(rows, { 15: MERGED('someone/else') }), (f) => {
    const before = f.raw();
    const r = f.cli('reconcile');
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /^skipped w1 extra \(PR #15\): branch mismatch: registry b, GitHub someone\/else$/m);
    assert.match(r.out, /^skipped w1 extra \(PR #16\): .*HTTP 502/m);
    assert.equal(f.raw(), before);
  });
});

test('reconcile --dry-run prints the extra it would record and writes nothing', () => {
  const rows = [{ session: 'w1', state: 'open', pr: 12, extra_prs: [extra(15, 'b')] }];
  using(reconcileFixture(rows, { 12: OPEN('p/w1'), 15: MERGED('b') }), (f) => {
    const before = f.raw();
    const r = f.cli('reconcile', '--dry-run');
    assert.match(r.out, /^\[dry run\] merged w1 extra \(PR #15 /m);
    assert.equal(f.raw(), before);
    assert.ok(!existsSync(`${f.file}.bak`));
  });
});

test('reconcile --close-stale keeps an old session whose only PR is an extra', () => {
  const rows = [{ session: 'w1', state: 'verified', claimed_at: AT, extra_prs: [extra(15, 'b')] }];
  using(reconcileFixture(rows, { 15: OPEN('b') }), (f) => {
    const r = f.cli('reconcile', '--close-stale');
    assert.doesNotMatch(r.out, /stale w1/);
    assert.equal(f.session().state, 'verified');
  });
});

test('an extra that finished since the read keeps what it has, and a replay changes nothing', () => {
  const facts = new Map([['w1', new Map([[15, { state: 'merged', merged_at: 'x' }], [16, { state: 'closed', closed_at: 'y' }]])]]);
  const done = extra(16, 'c', { state: 'merged', merged_at: AT });
  const once = applyExtras({ version: 1, sessions: [{ session: 'w1', extra_prs: [extra(15, 'b'), done] }, { session: 'w2' }] }, facts);
  assert.deepEqual(once.sessions, [{ session: 'w1', extra_prs: [extra(15, 'b', { state: 'merged', merged_at: 'x' }), done] }, { session: 'w2' }]);
  assert.deepEqual(applyExtras(once, facts), once);
});
