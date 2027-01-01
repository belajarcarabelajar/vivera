// scripts/registry-request-check.test.mjs
//
// The "Request check" table that `open` wants in a pull request body: the parser, and
// the refusal through the CLI with a fake gh and a temporary git repository.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { requestCheck } from './lib/registry-request-check.mjs';
import { BODY, fixture, git, using } from './lib/registry-extra-test-helpers.mjs';

const HEAD = '| Item | Evidence | Result |\n|---|---|---|\n';
const RISKS = '\n## Open risks\n\nnone\n'; // its own cases are in registry-open-risks.test.mjs
const section = (rows, { heading = '## Request check', head = HEAD } = {}) => `intro\n\n${heading}\n\n${head}${rows}\n\n## Next\n\ntext\n${RISKS}`;
const passes = (body, why) => assert.deepEqual(requestCheck(body), {}, why);
const refuses = (body, pattern) => assert.match(requestCheck(body).error ?? 'accepted', pattern, body);
const NO_TABLE = /no "## Request check" section with a table/;

test('a complete table passes at heading level 2 or 3, in any letter case, with extra columns', () => {
  passes(BODY);
  passes(section('| a | exit 0 | done |', { heading: '### REQUEST Check' }));
  passes(section('| 1 | a | exit 0 | me | done |', { head: '| # | ITEM | evidence | Owner | Result |\n|-|:-:|--|---|---|\n' }));
  passes(section('a | exit 0 | done', { head: 'Item | Evidence | Result\n---|---|---\n' }), 'no outer pipes');
  passes(section('| a | exit 0 | done |').replaceAll('\n', '\r\n'), 'CRLF');
});

test('a body without the section, the columns in order, or a data row is refused with a three-line example', () => {
  refuses('body\n', NO_TABLE);
  refuses(section(''), NO_TABLE);
  refuses(section('| a | exit 0 | done |', { heading: '#### Request check' }), NO_TABLE);
  refuses(section('| a | done | exit 0 |', { head: '| Item | Result | Evidence |\n|---|---|---|\n' }), NO_TABLE);
  refuses(section('| a | exit 0 |', { head: '| Item | Evidence |\n|---|---|\n' }), NO_TABLE);
  refuses(`## Request check\n\nnone\n\n## Other\n\n${HEAD}| a | exit 0 | done |\n`, NO_TABLE);
  const lines = requestCheck('body\n').error.split('\n');
  assert.equal(lines.filter((l) => l.startsWith('|')).length, 3);
  passes(`## Request check\n\n${lines.filter((l) => l.startsWith('|')).join('\n')}\n${RISKS}`, 'the printed example is itself accepted');
});

test('a row without evidence or without a result is refused by the name of its item', () => {
  for (const cell of ['', '-', 'n/a', 'N/A', 'todo', 'TBD', 'Pending', '`TODO`', '**tbd**', 'pending.']) {
    refuses(section(`| good | exit 0 | done |\n| the limit | ${cell} | done |`), /row "the limit" has no evidence/);
  }
  refuses(section('| the limit | exit 0 | |'), /row "the limit" has no result/);
  refuses(section('| the limit |'), /row "the limit" has no evidence and no result/);
  refuses(section('| | exit 0 | |'), /row "1" has no result/);
  assert.doesNotMatch(requestCheck(section('| good | exit 0 | done |\n| bad | - | done |')).error, /good/);
  passes(section('| a | pending jobs: 0, exit 0 | done |'), 'a placeholder word inside real evidence');
});

test('a pipe in a code span or escaped does not split a cell', () => {
  passes(section('| a | `rg x | wc -l` | done |'));
  refuses(section('| a `x | y` | | done |'), /row "a `x \| y`" has no evidence/);
  refuses(section('| a \\| b | | done |'), /row "a \| b" has no evidence/);
});

test('a table inside a fenced code block does not count, also when the fence holds a shorter one', () => {
  const table = `## Request check\n\n${HEAD}| a | exit 0 | done |\n`;
  const three = '`'.repeat(3);
  refuses(`${three}md\n${table}${three}\n`, NO_TABLE);
  refuses(`${three}\`md\n${three}\n${table}${three}\`\n`, NO_TABLE);
  refuses(`~~~\n${three}\n${table}~~~\n`, NO_TABLE);
  passes(`${three}sh\nls\n${three}\n\n${table}${RISKS}`);
});

test('a waiver with a reason replaces the check, an empty one does not', () => {
  assert.deepEqual(requestCheck('body\n', 'only a\nversion bump'), { line: 'Request check waived: only a version bump' });
  assert.match(requestCheck('body\n', ' ').error, NO_TABLE);
});

// ---------- through the CLI ----------

function openFixture(row) {
  const f = fixture([{ session: 'w1', ...row }]);
  const origin = path.join(f.dir, 'origin.git');
  mkdirSync(f.repo);
  git(f.dir, 'init', '-q', '--bare', '-b', 'main', origin);
  git(f.repo, 'init', '-q', '-b', 'main');
  git(f.repo, 'commit', '-q', '--allow-empty', '-m', 'seed');
  git(f.repo, 'remote', 'add', 'origin', origin);
  git(f.repo, 'update-ref', 'refs/remotes/origin/main', 'main');
  git(f.repo, 'branch', 'p/w1');
  git(f.repo, 'branch', 'p/w1-docs');
  return {
    ...f,
    open: (body, ...args) => {
      const file = path.join(f.dir, 'body.md');
      writeFileSync(file, body);
      return f.cli('open', 'w1', '--title', 'T', '--body-file', file, '--self-review', 'fixture', ...args);
    },
    pushed: () => git(origin, 'for-each-ref', '--format=%(refname:short)', 'refs/heads'),
    posted: () => readFileSync(`${f.log}.body`, 'utf8'),
  };
}

for (const [name, row, args] of [
  ['open', { state: 'verified' }, []],
  ['open --branch', { state: 'open', pr: 12 }, ['--branch', 'p/w1-docs']],
]) {
  test(`${name} refuses a body without the table before the push, and takes a table or a reason`, () => {
    using(openFixture(row), (f) => {
      const refused = f.open('body\n', ...args);
      assert.equal(refused.code, 2, refused.out + refused.err);
      assert.match(refused.err, NO_TABLE);
      assert.match(refused.err, /--no-request-check "<reason>"/);
      assert.match(f.open(BODY.replace('exit 0', 'todo'), ...args).err, /row "add the thing" has no evidence/);
      assert.deepEqual([f.pushed(), f.calls()], ['', []]);
      const waived = f.open('body\n', '--no-request-check', 'version bump only', ...args);
      assert.equal(waived.code, 0, waived.out + waived.err);
      assert.match(f.posted(), /## Review record\n\n- No independent review: fixture\n- Request check waived: version bump only\n/);
    });
    using(openFixture(row), (f) => {
      const ok = f.open(BODY, ...args);
      assert.equal(ok.code, 0, ok.out + ok.err);
      assert.doesNotMatch(f.posted(), /waived/);
    });
  });
}

test('open refuses a self-review of a large change before the push, and takes the words of the owner', () => {
  using(openFixture({ state: 'verified' }), (f) => {
    git(f.repo, 'checkout', '-q', 'p/w1');
    writeFileSync(path.join(f.repo, 'a.mjs'), 'x\n'.repeat(51));
    git(f.repo, 'add', 'a.mjs');
    git(f.repo, 'commit', '-q', '-m', 'large');
    const refused = f.open(BODY);
    assert.equal(refused.code, 2, refused.out + refused.err);
    assert.match(refused.err, /this change has 51/);
    assert.deepEqual([f.pushed(), f.calls()], ['', []]);
    const waived = f.open(BODY, '--owner-waiver', 'ship it');
    assert.equal(waived.code, 0, waived.out + waived.err);
    assert.match(f.posted(), /- No independent review: fixture \(51 changed code lines, allowed by the owner: "ship it"\)\n/);
  });
});

for (const [name, row, branch, args] of [
  ['open', { state: 'verified' }, 'p/w1', []],
  ['open --branch', { state: 'open', pr: 12 }, 'p/w1-docs', ['--branch', 'p/w1-docs']],
]) {
  test(`${name} refuses more than 400 code lines before the push, and only --size-waiver lets it through`, () => {
    using(openFixture(row), (f) => {
      git(f.repo, 'checkout', '-q', branch);
      writeFileSync(path.join(f.repo, 'a.mjs'), 'x\n'.repeat(401));
      git(f.repo, 'add', 'a.mjs');
      git(f.repo, 'commit', '-q', '-m', 'large');
      const noReview = ['--owner-waiver', 'skip the review', ...args];
      const refused = f.open(BODY, ...noReview);
      assert.equal(refused.code, 2, refused.out + refused.err);
      assert.match(refused.err, /at most 400 changed code lines and this change has 401/);
      assert.deepEqual([f.pushed(), f.calls()], ['', []]);
      const waived = f.open(BODY, '--size-waiver', 'keep it whole', ...noReview);
      assert.equal(waived.code, 0, waived.out + waived.err);
      assert.match(f.posted(), /- Size: 401 changed code lines, above the limit of 400, allowed by the owner: "keep it whole"\n/);
    });
  });
}

test('open takes a large config change with a review and no size waiver', () => {
  using(openFixture({ state: 'verified' }), (f) => {
    git(f.repo, 'checkout', '-q', 'p/w1');
    writeFileSync(path.join(f.repo, 'a.yaml'), 'x\n'.repeat(401));
    git(f.repo, 'add', 'a.yaml');
    git(f.repo, 'commit', '-q', '-m', 'config');
    const r = f.open(BODY, '--owner-waiver', 'skip the review');
    assert.equal(r.code, 0, r.out + r.err);
    assert.doesNotMatch(f.posted(), /- Size:/);
  });
});
