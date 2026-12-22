// scripts/plan-publish-daily.test.mjs
//
// The two publisher options the daily drift job uses (2026-12-14, Iwan):
//   --all --complete-only   publish only plans whose status is Complete
//   --check --all --complete-only   (2026-12-23) drift on an unfinished plan is a note,
//                           not a failure
//   --check --all --fetch   also report plans whose local checkout is behind
//                           its upstream, as BEHIND, instead of calling them clean

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'scripts', 'plan-publish.mjs');
const PLANS = path.join('docs', 'code-plan', 'plans');

function git(args, cwd) {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return (r.stdout || '').trim();
}

const plan = (status, title = 'Plan') => (status === null
  ? `# ${title}\n\nNo frontmatter status.\n`
  : `---\ntitle: ${title}\nstatus: ${status}   # Draft|Approved|InProgress|Verification|Complete|Blocked\n---\n\n# ${title}\n`);

// A vault, a project whose plans dir is a clone of a bare remote, a second
// clone that plays "someone pushed", and the config that routes between them.
function fixture(tag) {
  const base = mkdtempSync(path.join(tmpdir(), `plan-publish-daily-${tag}-`));
  const vault = path.join(base, 'vault');
  mkdirSync(vault, { recursive: true });
  git(['init', '-q', '-b', 'main'], vault);
  const remote = path.join(base, 'remote.git');
  git(['init', '-q', '--bare', '-b', 'main', remote], base);
  const proj = path.join(base, 'proj');
  git(['clone', '-q', remote, proj], base);
  mkdirSync(path.join(proj, PLANS), { recursive: true });
  const config = path.join(base, 'plans.publish.json');
  writeFileSync(config, JSON.stringify({
    vault, destDirTemplate: '01 - Projects/{project}/plans', stageInVault: false,
    projects: [{ name: 'demo', root: proj, mirror: true }],
  }), 'utf8');
  return {
    base, vault, proj, remote, config,
    write(name, body, root = proj) {
      mkdirSync(path.join(root, PLANS), { recursive: true });
      writeFileSync(path.join(root, PLANS, name), body, 'utf8');
    },
    mirrored: (name) => existsSync(path.join(vault, '01 - Projects', 'demo', 'plans', name)),
    commitPush(root = proj, msg = 'plans') {
      git(['add', '-A'], root);
      git(['commit', '-q', '-m', msg], root);
      git(['push', '-q', 'origin', 'HEAD:main'], root);
    },
    otherClone() {
      const other = path.join(base, 'other');
      git(['clone', '-q', remote, other], base);
      return other;
    },
  };
}

function run(f, args) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd: ROOT, encoding: 'utf8', env: { ...process.env, PLAN_PUBLISH_CONFIG: f.config },
  });
  return { code: r.status, out: (r.stdout ?? '') + (r.stderr ?? '') };
}

// ---------- --complete-only ----------

test('--all --complete-only publishes Complete plans and skips unfinished ones', () => {
  const f = fixture('complete');
  try {
    f.write('2026-12-01-done.md', plan('Complete'));
    f.write('2026-12-02-wip.md', plan('InProgress'));
    f.write('2026-12-03-draft.md', plan('Draft'));
    const r = run(f, ['--all', '--complete-only']);
    assert.equal(r.code, 0, r.out);
    assert.ok(f.mirrored('2026-12-01-done.md'));
    assert.ok(!f.mirrored('2026-12-02-wip.md'));
    assert.ok(!f.mirrored('2026-12-03-draft.md'));
    assert.match(r.out, /tally: 3 total · 1 published · 0 skipped-idempotent · 0 failed · 2 skipped-unfinished/);
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test('a sibling file without its own status follows its parent plan', () => {
  const f = fixture('sibling');
  try {
    f.write('2026-12-01-done.md', plan('Complete'));
    f.write('2026-12-01-done.evidence.md', plan(null, 'Evidence'));
    f.write('2026-12-02-wip.md', plan('Approved'));
    f.write('2026-12-02-wip.evidence.md', plan(null, 'Evidence'));
    f.write('research-orphan.md', plan(null, 'Orphan'));
    const r = run(f, ['--all', '--complete-only']);
    assert.equal(r.code, 0, r.out);
    assert.ok(f.mirrored('2026-12-01-done.evidence.md'), 'evidence of a Complete plan is published');
    assert.ok(!f.mirrored('2026-12-02-wip.evidence.md'), 'evidence of an unfinished plan is not');
    assert.ok(!f.mirrored('research-orphan.md'), 'no status and no parent is not Complete');
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test('without --complete-only, --all still publishes every plan', () => {
  const f = fixture('all');
  try {
    f.write('2026-12-02-wip.md', plan('InProgress'));
    const r = run(f, ['--all']);
    assert.equal(r.code, 0, r.out);
    assert.ok(f.mirrored('2026-12-02-wip.md'));
    assert.doesNotMatch(r.out, /skipped-unfinished/);
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test('--check --all --complete-only notes drift on unfinished plans and exits 0', () => {
  const f = fixture('note');
  try {
    f.write('2026-12-01-done.md', plan('Complete'));
    f.write('2026-12-02-wip.md', plan('Approved'));
    assert.equal(run(f, ['--all']).code, 0);
    f.write('2026-12-02-wip.md', plan('Approved', 'Edited'));
    f.write('2026-12-02-wip.evidence.md', plan(null, 'Evidence'));
    const r = run(f, ['--check', '--all', '--complete-only']);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /📝 2026-12-02-wip\.md: DRIFT .*unfinished/);
    assert.match(r.out, /📝 2026-12-02-wip\.evidence\.md: MISSING .*unfinished/);
    assert.match(r.out, /1\/3 mirror\(s\) match their source, 2 of unfinished plans differ/);
    assert.doesNotMatch(r.out, /All 3 mirror/, 'the summary never claims a match that is not there');
    assert.equal(run(f, ['--check', '--all']).code, 1, 'without the option it still fails');
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test('--check --all --complete-only still fails on a Complete plan, and on a file with no status and no parent', () => {
  const f = fixture('note-fail');
  try {
    f.write('2026-12-02-wip.md', plan('Approved'));
    f.write('2026-12-01-done.md', plan('Complete'));
    let r = run(f, ['--check', '--all', '--complete-only']);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /❌ 2026-12-01-done\.md: MISSING/);
    assert.match(r.out, /1\/2 mirror\(s\) drifted, missing or behind/);
    rmSync(path.join(f.proj, PLANS, '2026-12-01-done.md'));
    f.write('research-orphan.md', plan(null, 'Orphan'));
    r = run(f, ['--check', '--all', '--complete-only']);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /❌ research-orphan\.md: MISSING/);
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test('--check --all --complete-only --fetch still fails when an unfinished plan is BEHIND', () => {
  const f = fixture('note-behind');
  try {
    f.write('2026-12-02-wip.md', plan('Approved'));
    f.commitPush();
    assert.equal(run(f, ['--all']).code, 0);
    const other = f.otherClone();
    f.write('2026-12-02-wip.md', plan('Approved', 'Edited upstream'), other);
    f.commitPush(other, 'edit upstream');
    const r = run(f, ['--check', '--all', '--complete-only', '--fetch']);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /❌ 2026-12-02-wip\.md: BEHIND/);
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test('--complete-only without --all is a usage error', () => {
  const f = fixture('usage');
  try {
    assert.equal(run(f, ['--check', '--complete-only', 'x.md']).code, 2);
    assert.equal(run(f, ['--complete-only', 'x.md']).code, 2);
    assert.equal(run(f, ['--all', '--fetch']).code, 2, '--fetch belongs to --check');
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

// ---------- --fetch: behind the upstream ----------

test('a plan changed upstream is BEHIND after --fetch, even when its mirror matches the local copy', () => {
  const f = fixture('behind');
  try {
    f.write('2026-12-01-done.md', plan('Complete'));
    f.write('2026-12-05-other.md', plan('Complete', 'Other'));
    f.commitPush();
    assert.equal(run(f, ['--all']).code, 0);
    assert.equal(run(f, ['--check', '--all', '--fetch']).code, 0, 'up to date: clean');

    const other = f.otherClone();
    f.write('2026-12-01-done.md', plan('Complete', 'Edited upstream'), other);
    f.write('2026-12-09-new.md', plan('Complete', 'New upstream'), other);
    f.commitPush(other, 'edit upstream');

    const r = run(f, ['--check', '--all', '--fetch']);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /2026-12-01-done\.md: BEHIND .*1 commit\(s\) behind origin\/main/);
    assert.match(r.out, /2026-12-09-new\.md: BEHIND/);
    assert.match(r.out, /✅ 2026-12-05-other\.md/, 'a plan the upstream did not touch stays OK');
    assert.match(r.out, /2\/3 mirror\(s\) drifted, missing or behind/);
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test('without --fetch the check reads the last fetched refs, so a later push is not seen', () => {
  const f = fixture('nofetch');
  try {
    f.write('2026-12-01-done.md', plan('Complete'));
    f.commitPush();
    run(f, ['--all']);
    const other = f.otherClone();
    f.write('2026-12-01-done.md', plan('Complete', 'Edited upstream'), other);
    f.commitPush(other, 'edit upstream');
    assert.equal(run(f, ['--check', '--all']).code, 0);
    git(['fetch', '-q'], f.proj);
    const r = run(f, ['--check', '--all']);
    assert.equal(r.code, 1, 'once fetched, the stale copy is BEHIND');
    assert.match(r.out, /BEHIND/);
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test('a project that is not a git checkout is checked as before', () => {
  const f = fixture('nogit');
  try {
    rmSync(path.join(f.proj, '.git'), { recursive: true, force: true });
    f.write('2026-12-01-done.md', plan('Complete'));
    run(f, ['--all']);
    const r = run(f, ['--check', '--all', '--fetch']);
    assert.equal(r.code, 0, r.out);
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});
