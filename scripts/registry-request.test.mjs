// scripts/registry-request.test.mjs
//
// The owner's own words in a session's registry entry: claim --request-file saves them, the
// end of the session removes them, and no output but bun run sessions shows them.

import { spyOn, test } from 'bun:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { BODY, fixture, git, using } from './lib/registry-extra-test-helpers.mjs';
import { claimSlot, loadRegistry, mutateRegistry, saveRegistry } from './pr-registry.mjs';

const WORDS = '  Jual kursus ini Rp149.000, bukan $& lain.\r\n\n- "tanpa diskon" \u2713\n\n';
const SECRET = 'ghp_' + 'a1B2'.repeat(9);

// A fixture with a claim command; it writes its request to a file first.
function claimed(rows = [], answers) {
  const f = fixture(rows, answers);
  mkdirSync(f.repo);
  const claim = (...args) => f.cli('claim', '--plan', 'p', '--session', 'w1', '--repo', f.repo, ...args);
  const file = path.join(f.dir, 'request.txt');
  return {
    ...f, claim,
    save: (text) => {
      writeFileSync(file, text);
      return claim('--request-file', file);
    },
    backup: () => (existsSync(`${f.file}.bak`) ? readFileSync(`${f.file}.bak`, 'utf8') : ''),
  };
}
const ok = (r) => assert.equal(r.code, 0, r.out + r.err);

test('claim saves the whole text unchanged and does not print it', () => using(claimed(), (f) => {
  const r = f.save(WORDS);
  ok(r);
  assert.equal(f.session().request, WORDS);
  assert.ok(!(r.out + r.err).includes('Rp149.000'));
  assert.doesNotMatch(r.err, /warning/);
}));

test('a later request goes below the first one, after a line with the time', () => using(claimed(), (f) => {
  ok(f.save('first wish'));
  ok(f.save('second wish'));
  assert.match(f.session().request, /^first wish\n\n--- added \d{4}-\d{2}-\d{2}T[\d:.]+Z ---\n\nsecond wish$/);
}));

test('only the same text twice in a row is added once, and the claim says so', () => using(claimed(), (f) => {
  for (const text of ['blue one', 'red', 'blue one', 'blue']) assert.match(f.save(text).err, /^request saved: \d+ of 20000 characters$/m);
  const saved = f.session().request;
  assert.deepEqual(saved.split(/\n\n--- added \S+ ---\n\n/), ['blue one', 'red', 'blue one', 'blue']);
  for (const text of ['blue\n', saved]) {
    const r = f.save(text);
    ok(r);
    assert.match(r.err, /^request not added: it is the last saved one \(\d+ of 20000 characters\)$/m);
    assert.equal(f.session().request, saved);
  }
}));

test('a secret is masked before the text is stored, and the masked text counts as the same one', () => using(claimed(), (f) => {
  const r = f.save(`use ${SECRET} for the upload`);
  ok(r);
  const saved = f.session().request;
  assert.match(saved, /^use \[REDACTED:github-token\] for the upload$/);
  assert.match(r.err, /masked: github-token/);
  for (const text of [saved, `use ${SECRET} for the upload`]) ok(f.save(text));
  assert.equal(f.session().request, saved);
  assert.ok(!(f.raw() + f.backup() + r.out + r.err).includes(SECRET));
}));

// Put together from parts, so that this file passes the secret gate.
const KEY = 'aB3dE5gH7jK9mN2pQ4sT6vW8yZ1cF3bD5fG';
const SHAPES = [
  ['SECRET_KEY=', 'x/y+' + KEY], ['STRIPE_SECRET_KEY=', KEY], ['TOKEN_VALUE: ', KEY], ["secretKey: '", KEY], ['myTokenText = ', `${KEY}/+${KEY}`],
  ['', 'AS' + 'IAQWERTYUIOP123456'], ['', 'AI' + `za${KEY}`], ['', `sk-${'proj'}-${KEY}`], ['', `sk_${'live'}_${KEY}`], ['', `xox${'b'}-123-${KEY}`],
  ['postgres://', 'root', ':', 'root', '@db.example.com/shop'], ['mongodb+srv://u:', 'p@ss/w', '@h/x'], ['redis://:', 'onlyletters', '@h'],
  ['-----BEGIN ' + 'PRIVATE KEY-----\n', `${KEY}${KEY}\n${KEY}${KEY}\nshortEnd==`, '\n'],
];
test('every known shape of a secret is masked, and the words around it stay', () => using(claimed(), (f) => {
  for (const [i, [before, ...rest]] of SHAPES.entries()) {
    const secret = rest.length > 2 ? rest[2] : rest[0];
    const text = `first ${before}${rest.join('')} last ${i}.`;
    assert.match(f.save(text).err, /masked: /, before + secret);
    const saved = f.session().request.split('---\n\n').pop();
    assert.ok(!saved.replace('root:', '').includes(secret), saved);
    assert.match(saved, /^first [^]*\[REDACTED:[^]* last \d+\.$/);
    assert.match(f.save(saved).err, /not added/);
  }
  assert.ok(!f.raw().includes(KEY));
}));

test('words about keys and tokens stay as they are', () => using(claimed(), (f) => {
  const text = 'Design tokens: semantic-color-tokens, TOKEN_NAME=MY_LONG_CONSTANT_NAME_2, see postgres://localhost:5432/shop and sk-learn.';
  ok(f.save(text));
  assert.equal(f.session().request, text);
}));

test('a session holds 20,000 characters; more is refused and nothing changes', () => using(claimed(), (f) => {
  const refused = f.save('x'.repeat(20_001));
  assert.equal(refused.code, 1);
  assert.match(refused.err, /20001 characters.*limit is 20000/);
  assert.equal(f.session(), undefined);
  ok(f.save('x'.repeat(20_000)));
  const before = f.raw();
  assert.equal(f.save('y').code, 1);
  assert.equal(f.raw(), before);
  ok(f.save('x'.repeat(20_000)));
}));

test('a missing, empty, unreadable or non-text file is an error before anything is claimed', () => using(claimed(), (f) => {
  const before = f.raw();
  const bad = (r, why) => {
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.err, why);
    assert.equal(f.raw(), before);
  };
  bad(f.claim('--request-file', path.join(f.dir, 'none.txt')), /--request-file .*none\.txt.*ENOENT/);
  bad(f.claim('--request-file', f.dir), /--request-file .*EISDIR/);
  bad(f.save(' \n\t\n'), /--request-file .*is empty/);
  bad(f.save(Buffer.from([0x68, 0x69, 0xff, 0xfe])), /--request-file .*not UTF-8/);
}));

test('a new claim without the option works and says once how to save the request', () => using(claimed(), (f) => {
  const r = f.claim();
  ok(r);
  assert.equal(f.session().state, 'isolated');
  assert.equal(r.err.match(/^warning/gm).length, 1);
  assert.match(r.err, /claim --plan p --session w1 --request-file <file>/);
  assert.doesNotMatch(f.claim().err, /warning/);
}));

test('the text survives a write by another session between the read and the save, once', async () => {
  const { withRequest } = await import('./lib/registry-request.mjs');
  using(claimed(), (f) => {
    const slot = (session) => ({ plan: 'p', session, repoRoot: f.repo, root: f.dir });
    ok(f.save('first wish'));
    let calls = 0;
    const { attempts } = mutateRegistry((registry) => {
      calls++;
      if (calls === 1) mutateRegistry((r) => withRequest(claimSlot(r, slot('w1')), { text: 'second wish' }, 'T1'), { registryPath: f.file });
      return withRequest(claimSlot(registry, slot('w1')), { text: 'second wish' }, 'T2');
    }, { registryPath: f.file });
    assert.equal(attempts, 2);
    assert.equal(f.session().request, 'first wish\n\n--- added T1 ---\n\nsecond wish');
  });
});

test('the text stays through active, verified and open', () => using(claimed(), (f) => {
  git(f.repo, 'init', '-q', '-b', 'main');
  ok(f.save('first wish'));
  for (const [state, ...args] of [['active', 'state', 'w1', 'active'], ['verified', 'state', 'w1', 'verified'], ['open', 'pr', 'w1', '--number', '12']]) {
    ok(f.cli(...args));
    assert.deepEqual([f.session().state, f.session().request], [state, 'first wish']);
  }
}));

// ---------- the end of a session ----------

const old = '2026-01-01T00:00:00Z';
const gone = (f, state) => {
  assert.equal(f.session().state, state);
  for (const text of [f.raw(), f.backup()]) assert.ok(!text.includes('first wish'), text);
  assert.equal(f.session('w2').request, 'the other wish');
};
const other = { session: 'w2', state: 'active', request: 'the other wish' };
const GH = { mergedAt: old, closedAt: old, headRefName: 'p/w1' };
const ENDS = [
  ['state closed', { state: 'active' }, 'closed', ['state', 'w1', 'closed']],
  ['state merged', { state: 'open', pr: 12 }, 'merged', ['state', 'w1', 'merged']],
  ['reconcile of a merged PR', { state: 'open', pr: 12 }, 'merged', ['reconcile'], { 12: { ...GH, state: 'MERGED' } }],
  ['reconcile of a closed PR', { state: 'open', pr: 12 }, 'closed', ['reconcile'], { 12: { ...GH, state: 'CLOSED' } }],
  ['reconcile --close-stale', { state: 'active', claimed_at: old }, 'closed', ['reconcile', '--close-stale']],
];
for (const [name, row, state, args, answers] of ENDS) {
  test(`${name} removes the saved request, also from the backup file`, () => using(claimed([{ session: 'w1', request: 'first wish', ...row }, other], answers), (f) => {
    git(f.repo, 'init', '-q', '-b', 'main');
    git(f.repo, 'remote', 'add', 'origin', 'https://github.com/acme/widgets.git');
    f.cli(...args);
    gone(f, state);
  }));
}

test('a backup that cannot be cleaned is a warning, because the change itself is saved', () => using(claimed([{ session: 'w1', state: 'active', request: 'first wish' }]), (f) => {
  const registry = loadRegistry(f.file);
  registry.sessions[0].state = 'closed';
  writeFileSync(f.file, '{ "request": "first wish", broken');
  const warned = spyOn(console, 'error').mockImplementation(() => {});
  try {
    saveRegistry(registry, f.file);
    assert.match(warned.mock.calls.join('\n'), /^warning: the change is saved, but .*\.bak may still hold the request of an ended session: /);
  } finally {
    warned.mockRestore();
  }
  assert.deepEqual([f.session().state, f.session().request], ['closed', undefined]);
}));

test('a request for a session that has ended is refused', () => using(claimed([{ session: 'w1', state: 'merged', pr: 12 }]), (f) => {
  const before = f.raw();
  const r = f.save('one more wish');
  assert.equal(r.code, 1);
  assert.match(r.err, /session "w1" is merged.*new session/);
  assert.equal(f.raw(), before);
}));

// ---------- what other commands print ----------

test('status, order, surface and the error for a broken entry do not print it', () => using(claimed([{ session: 'w1', state: 'active', request: 'first wish' }]), (f) => {
  for (const args of [['status'], ['order'], ['surface', 'w1']]) {
    const r = f.cli(...args);
    ok(r);
    assert.match(r.out, /w1/);
    assert.ok(!(r.out + r.err).includes('first wish'), args[0]);
  }
  const registry = loadRegistry(f.file);
  delete registry.sessions[0].branch;
  writeFileSync(f.file, JSON.stringify(registry));
  const r = f.cli('status');
  assert.match(r.err, /missing "branch".*w1/);
  assert.ok(!r.err.includes('first wish'));
}));

test('open sends nothing of it to GitHub', () => using(claimed([{ session: 'w1', state: 'verified', request: 'first wish' }]), (f) => {
  const origin = path.join(f.dir, 'origin.git');
  git(f.dir, 'init', '-q', '--bare', '-b', 'main', origin);
  git(f.repo, 'init', '-q', '-b', 'main');
  git(f.repo, 'commit', '-q', '--allow-empty', '-m', 'seed');
  git(f.repo, 'remote', 'add', 'origin', origin);
  git(f.repo, 'update-ref', 'refs/remotes/origin/main', 'main');
  git(f.repo, 'branch', 'p/w1');
  const body = path.join(f.dir, 'body.md');
  writeFileSync(body, BODY);
  const r = f.cli('open', 'w1', '--title', 'T', '--body-file', body, '--self-review', 'fixture');
  ok(r);
  const sent = f.calls().join('\n') + readFileSync(`${f.log}.body`, 'utf8');
  assert.match(sent, /pr create/);
  assert.ok(!(sent + r.out + r.err).includes('first wish'));
  assert.equal(f.session().request, 'first wish');
}));
