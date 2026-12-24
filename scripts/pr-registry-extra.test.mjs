// scripts/pr-registry-extra.test.mjs
//
// One session, more than one pull request: `pr --extra`, `open --branch`, and the
// extras in `status`. The registry is a temporary file, git runs in
// a temporary repository with a bare origin, and a fake `gh` on PATH logs each call.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { loadRegistry, saveRegistry } from './pr-registry.mjs';
import { writeReceipt } from './lib/gate-receipt.mjs';
import { AT, BODY, extra, fixture, git, using } from './lib/registry-extra-test-helpers.mjs';

// ---------- pr --extra ----------

for (const state of ['verified', 'open', 'merged']) {
  test(`pr --extra records a second PR on a session that is ${state} and leaves the main PR alone`, () => using(fixture([{ session: 'w1', state, pr: 12 }]), (f) => {
    const r = f.cli('pr', 'w1', '--number', '15', '--extra', '--branch', 'p/w1-docs');
    assert.equal(r.code, 0, r.out + r.err);
    const s = f.session();
    assert.equal(s.pr, 12);
    assert.equal(s.state, state);
    assert.equal(s.extra_prs.length, 1);
    const { recorded_at: at, ...rest } = s.extra_prs[0];
    assert.deepEqual(rest, { number: 15, branch: 'p/w1-docs', state: 'open' });
    assert.ok(Date.now() - Date.parse(at) < 60000, at);
    assert.match(r.out, /recorded extra PR #15 for w1/);
  }));
}

for (const state of ['isolated', 'active', 'closed']) {
  test(`pr --extra is refused on a session that is ${state}`, () => using(fixture([{ session: 'w1', state }]), (f) => {
    const before = f.raw();
    const r = f.cli('pr', 'w1', '--number', '15', '--extra', '--branch', 'b');
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.err, new RegExp(`"w1" is ${state}`));
    assert.equal(f.raw(), before);
  }));
}

test('pr --extra refuses a number that is already recorded in the same repository', () => {
  const rows = [
    { session: 'w1', state: 'open', pr: 12, extra_prs: [extra(15, 'p/w1-docs')] },
    { session: 'w2', state: 'open', pr: 20, extra_prs: [extra(21, 'p/w2-docs')] },
    { session: 'other', state: 'open', pr: 30, repo: '/elsewhere/gadgets' },
  ];
  using(fixture(rows), (f) => {
    const add = (n) => f.cli('pr', 'w1', '--number', String(n), '--extra', '--branch', 'b');
    for (const [n, owner] of [[12, 'w1'], [15, 'w1'], [20, 'w2'], [21, 'w2']]) {
      const r = add(n);
      assert.equal(r.code, 1, `#${n}: ${r.out}${r.err}`);
      assert.match(r.err, new RegExp(`"${owner}" already records PR #${n}`));
    }
    assert.equal(add(30).code, 0, 'the same number in another repository is another PR');
  });
});

test('pr --extra accepts a number another session finished long ago, because a repository can restart at #1', () => {
  const recent = new Date(Date.now() - 86400000).toISOString();
  const rows = [
    { session: 'w1', state: 'open', pr: 12 },
    { session: 'old', state: 'merged', pr: 29, merged_at: AT, extra_prs: [extra(31, 'p/old-docs', { state: 'closed', closed_at: AT })] },
    { session: 'new', state: 'merged', pr: 40, merged_at: recent, extra_prs: [extra(41, 'p/new-docs', { state: 'merged', merged_at: recent })] },
  ];
  using(fixture(rows), (f) => {
    const add = (n) => f.cli('pr', 'w1', '--number', String(n), '--extra', '--branch', 'b');
    for (const n of [29, 31]) assert.equal(add(n).code, 0, `#${n} was finished long ago`);
    for (const n of [40, 41]) assert.match(add(n).err, new RegExp(`"new" already records PR #${n}`));
  });
});

test('pr --extra compares legacy sessions without a repo by their worktree directory', () => {
  const rows = [{ session: 'w1', state: 'open', pr: 12 }, { session: 'w2', state: 'open', pr: 20, repo: undefined }];
  using(fixture(rows), (f) => {
    const r = f.cli('pr', 'w1', '--number', '20', '--extra', '--branch', 'b');
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.err, /"w2" already records PR #20/);
  });
});

test('pr --extra refuses a bad branch name, a bad number and a missing branch', () => using(fixture([{ session: 'w1', state: 'open', pr: 12 }]), (f) => {
  const before = f.raw();
  for (const branch of ['-rf', 'a..b', 'a b', 'x.lock']) {
    const r = f.cli('pr', 'w1', '--number', '15', '--extra', '--branch', branch);
    assert.equal(r.code, 1, `${branch}: ${r.out}${r.err}`);
    assert.match(r.err, /branch/);
  }
  assert.match(f.cli('pr', 'w1', '--number', 'x', '--extra', '--branch', 'b').err, /positive integer/);
  assert.equal(f.cli('pr', 'w1', '--number', '15', '--extra').code, 2);
  assert.equal(f.raw(), before);
}));

test('pr without --extra still refuses a second number and points at --extra', () => using(fixture([{ session: 'w1', state: 'open', pr: 12 }]), (f) => {
  const r = f.cli('pr', 'w1', '--number', '15');
  assert.equal(r.code, 1, r.out + r.err);
  assert.match(r.err, /already records PR #12; refusing to repoint it at #15/);
  assert.match(r.err, /--extra --branch/);
}));

test('pr --extra refuses the branch of the session itself, its base and a branch another session owns', () => {
  const rows = [
    { session: 'w1', state: 'open', pr: 12 },
    { session: 'w2', state: 'open', pr: 20, extra_prs: [extra(21, 'p/w2-docs'), extra(22, 'p/w2-old', { state: 'closed' })] },
    { session: 'other', state: 'open', pr: 30, repo: '/elsewhere/gadgets' },
  ];
  using(fixture(rows), (f) => {
    const before = f.raw();
    const add = (n, branch) => f.cli('pr', 'w1', '--number', String(n), '--extra', '--branch', branch);
    for (const [branch, why] of [['p/w1', /session's own branch/], ['main', /session's own base/], ['p/w2', /"w2"/], ['p/w2-docs', /"w2"/]]) {
      const r = add(50, branch);
      assert.equal(r.code, 1, `${branch}: ${r.out}${r.err}`);
      assert.match(r.err, why);
    }
    assert.equal(f.raw(), before);
    assert.equal(add(51, 'p/w2-old').code, 0, 'the other extra is finished, so its branch is free');
    assert.equal(add(52, 'p/other').code, 0, 'the same branch name in another repository is another branch');
  });
});

test('pr --extra needs a main PR', () => using(fixture([{ session: 'w1', state: 'verified' }]), (f) => {
  const r = f.cli('pr', 'w1', '--number', '15', '--extra', '--branch', 'b');
  assert.equal(r.code, 1, r.out + r.err);
  assert.match(r.err, /no main PR/);
}));

test('pr refuses a main number that a session of the same repository holds as an extra', () => {
  const recent = new Date(Date.now() - 86400000).toISOString();
  const rows = [
    { session: 'w1', state: 'verified', extra_prs: [extra(15, 'b')] },
    { session: 'w2', state: 'open', pr: 20, extra_prs: [extra(21, 'c'), extra(22, 'd', { state: 'merged', merged_at: recent }), extra(23, 'e', { state: 'closed', closed_at: AT })] },
    { session: 'other', state: 'open', pr: 30, repo: '/elsewhere/gadgets', extra_prs: [extra(31, 'c')] },
  ];
  const main = (n) => {
    const f = fixture(rows);
    try {
      return { ...f.cli('pr', 'w1', '--number', String(n)), pr: f.session().pr };
    } finally { f.cleanup(); }
  };
  for (const [n, owner] of [[15, 'w1'], [21, 'w2'], [22, 'w2']]) {
    const r = main(n);
    assert.deepEqual([r.code, r.pr], [1, null], `#${n}: ${r.out}${r.err}`);
    assert.match(r.err, new RegExp(`"${owner}" already records PR #${n} as an extra`));
  }
  for (const n of [23, 31, 20]) assert.deepEqual([main(n).code, main(n).pr], [0, n], `#${n}`);
});

test('pr --branch without --extra is a usage error that points at --extra', () => using(fixture([{ session: 'w1', state: 'verified' }]), (f) => {
  const before = f.raw();
  const r = f.cli('pr', 'w1', '--number', '15', '--branch', 'b');
  assert.equal(r.code, 2, r.out + r.err);
  assert.match(r.err.split('\n')[0], /--extra/);
  assert.equal(f.raw(), before);
}));

// ---------- file shape and status ----------

test('a registry without extra_prs loads and saves unchanged', () => using(fixture([{ session: 'w1', state: 'open', pr: 12 }]), (f) => {
  const before = f.raw();
  saveRegistry(loadRegistry(f.file), f.file);
  assert.equal(f.raw(), before);
}));

test('a registry with a malformed extra is refused at load', () => {
  for (const bad of [{ number: 15 }, extra('--web', 'b'), extra(15, '-rf'), extra(15, 'b', { state: 'done' }), null]) {
    using(fixture([{ session: 'w1', state: 'open', pr: 12, extra_prs: [bad] }]), (f) => {
      assert.throws(() => loadRegistry(f.file), /session w1 has .*extra/, JSON.stringify(bad));
    });
  }
});

test('status shows the extras after the main number', () => {
  const rows = [
    { session: 'w1', state: 'open', pr: 12, extra_prs: [extra(15, 'b'), extra(16, 'c')] },
    { session: 'w2', state: 'open', pr: 20 },
  ];
  using(fixture(rows), (f) => {
    const { out } = f.cli('status');
    assert.match(out, /^w1 .* #12 \+#15 \+#16 +p\/w1$/m);
    assert.match(out, /^w2 .* #20 +p\/w2$/m);
  });
});

// ---------- open --branch ----------

// A repository whose gate writes receipts, with the session branch and p/w1-docs one
// commit ahead of it. `gate` records a receipt for a branch head.
function openFixture(row, ...others) {
  const f = fixture([{ session: 'w1', state: 'open', pr: 12, ...row }, ...others]);
  const origin = path.join(f.dir, 'origin.git');
  git(f.dir, 'init', '-q', '--bare', '-b', 'main', origin);
  git(f.dir, 'init', '-q', '-b', 'main', f.repo);
  mkdirSync(path.join(f.repo, 'scripts', 'lib'), { recursive: true });
  writeFileSync(path.join(f.repo, 'scripts', 'lib', 'gate-receipt.mjs'), '// writes receipts\n');
  git(f.repo, 'add', '-A');
  git(f.repo, 'commit', '-q', '-m', 'seed');
  git(f.repo, 'remote', 'add', 'origin', origin);
  git(f.repo, 'push', '-q', 'origin', 'main');
  git(f.repo, 'branch', 'p/w1');
  git(f.repo, 'checkout', '-q', '-b', 'p/w1-docs');
  git(f.repo, 'commit', '-q', '--allow-empty', '-m', 'docs');
  git(f.repo, 'checkout', '-q', 'main');
  const body = path.join(f.dir, 'body.md');
  writeFileSync(body, BODY);
  const openBare = (...args) => f.cli('open', 'w1', '--title', 'T', '--body-file', body, ...args);
  return {
    ...f, openBare,
    open: (branch, ...args) => openBare('--branch', branch, '--self-review', 'fixture', ...args),
    gate: (branch, code = 0) => writeReceipt(f.repo, { sha: git(f.repo, 'rev-parse', branch), base: 'origin/main', code, dirty: false, waived: [], source: 'local' }),
    pushed: () => git(origin, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n'),
    head: (branch) => git(f.repo, 'rev-parse', branch),
    originMain: () => git(origin, 'rev-parse', 'main'),
    body: () => readFileSync(`${f.log}.body`, 'utf8'),
  };
}

for (const state of ['open', 'merged']) {
  test(`open --branch pushes the other branch, creates its PR and records an extra while the session is ${state}`, () => using(openFixture({ state }), (f) => {
    f.gate('p/w1-docs');
    const r = f.open('p/w1-docs');
    assert.equal(r.code, 0, r.out + r.err);
    assert.deepEqual(f.pushed(), ['main', 'p/w1-docs']);
    assert.equal(f.calls().length, 1);
    assert.match(f.calls()[0], /^pr create --base main --head p\/w1-docs --title T --body-file \S+$/);
    assert.match(f.body(), /Gate: green at [0-9a-f]{12} \(local\)/);
    const s = f.session();
    assert.deepEqual([s.pr, s.state], [12, state]);
    assert.deepEqual(s.extra_prs.map((e) => [e.number, e.branch, e.state]), [[77, 'p/w1-docs', 'open']]);
    assert.match(r.out, /recorded extra PR #77 for w1/);
  }));
}

test('open --branch asks for the gate of that branch head, not of the session branch', () => using(openFixture(), (f) => {
  f.gate('p/w1');
  const missing = f.open('p/w1-docs');
  assert.equal(missing.code, 1, missing.out + missing.err);
  assert.match(missing.err, new RegExp(f.head('p/w1-docs').slice(0, 12)));
  assert.match(missing.err, /open w1 --branch p\/w1-docs .*--gate-waiver/);
  f.gate('p/w1-docs', 1);
  assert.match(f.open('p/w1-docs', '--gate-waiver', 'runner is down').err, /exited 1/);
  assert.deepEqual(f.pushed(), ['main']);
  assert.deepEqual(f.calls(), []);
}));

test('open --branch does not reuse the gate waiver of the session branch, it takes its own', () => using(openFixture({ gate_waiver: 'runner was down' }), (f) => {
  const r = f.open('p/w1-docs');
  assert.equal(r.code, 1, r.out + r.err);
  assert.equal(f.open('p/w1-docs', '--gate-waiver', 'still down').code, 0);
  assert.match(f.body(), /Gate waived: still down/);
}));

test('open --branch reads the review evidence on that branch', () => using(openFixture(), (f) => {
  f.gate('p/w1-docs');
  assert.equal(f.openBare('--branch', 'p/w1-docs').code, 2);
  const stale = f.openBare('--branch', 'p/w1-docs', '--review', `correct@${f.head('main')}`);
  assert.match(stale.err, /already on origin\/main/);
  assert.deepEqual(f.calls(), []);
  assert.equal(f.openBare('--branch', 'p/w1-docs', '--review', `correct@${f.head('p/w1-docs')}`).code, 0);
  assert.match(f.body(), /Independent review: correct at/);
}));

test('open --branch refuses a branch that is not a local head of its own and pushes nothing', () => using(openFixture(), (f) => {
  git(f.repo, 'commit', '-q', '--allow-empty', '-m', 'local only');
  const main = f.originMain();
  for (const branch of ['main', 'p/w1', 'HEAD', 'refs/heads/main', 'no-such', '-rf', 'a..b', '']) {
    const r = f.open(branch, '--gate-waiver', 'x');
    assert.equal(r.code, 1, `${branch}: ${r.out}${r.err}`);
    assert.match(r.err, /branch/, branch);
  }
  assert.deepEqual(f.pushed(), ['main']);
  assert.equal(f.originMain(), main);
  assert.deepEqual(f.calls(), []);
}));

test('open --branch needs a main PR and a session that is verified, open or merged', () => {
  for (const [row, why] of [[{ state: 'verified', pr: null }, /no main PR/], [{ state: 'active', pr: null }, /is active/], [{ state: 'closed' }, /is closed/]]) {
    using(openFixture(row), (f) => {
      f.gate('p/w1-docs');
      const r = f.open('p/w1-docs');
      assert.equal(r.code, 1, r.out + r.err);
      assert.match(r.err, why);
      assert.deepEqual(f.calls(), []);
    });
  }
});

test('open --branch refuses a branch another session of the repository owns, before the push', () => {
  const open = { session: 'w2', state: 'open', pr: 20 };
  const docs = 'p/w1-docs';
  for (const [other, code] of [
    [{ ...open, branch: docs }, 1],
    [{ ...open, extra_prs: [extra(21, docs)] }, 1],
    [{ ...open, extra_prs: [extra(21, docs, { state: 'closed', closed_at: AT })] }, 0],
    [{ ...open, branch: docs, repo: '/elsewhere/gadgets' }, 0],
  ]) {
    using(openFixture({}, other), (f) => {
      f.gate(docs);
      const r = f.open(docs);
      assert.equal(r.code, code, JSON.stringify(other) + r.out + r.err);
      if (code) assert.match(r.err, /branch p\/w1-docs belongs to session "w2"/);
      assert.equal(f.pushed().includes(docs), code === 0);
    });
  }
});

test('open --branch is a no-op when that branch already has an open extra', () => using(openFixture({ extra_prs: [extra(15, 'p/w1-docs')] }), (f) => {
  const r = f.open('p/w1-docs');
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /already open as PR #15/);
  assert.deepEqual(f.calls(), []);
}));

test('open --branch names the command that records a PR it created but could not record', () => using(openFixture({ extra_prs: [extra(77, 'p/old', { state: 'closed' })] }), (f) => {
  f.gate('p/w1-docs');
  const r = f.open('p/w1-docs');
  assert.equal(r.code, 1, r.out + r.err);
  assert.match(r.err, /pr w1 --number 77 --extra --branch p\/w1-docs/);
}));
