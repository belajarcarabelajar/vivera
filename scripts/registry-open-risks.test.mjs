// scripts/registry-open-risks.test.mjs
//
// The "Open risks" section that `open` wants in a pull request body, the refusal through
// the CLI with a fake gh, and the sentences of the skill and the template that ask for
// that section and for the fresh look.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { requestCheck } from './lib/registry-request-check.mjs';
import { BODY, fixture, git, using } from './lib/registry-extra-test-helpers.mjs';

const TABLE = '## Request check\n\n| Item | Evidence | Result |\n|---|---|---|\n| a | exit 0 | done |\n';
const withRisks = (text, heading = '## Open risks') => `${TABLE}\n${heading}\n\n${text}\n\n## Next\n\ntext\n`;
const passes = (text, heading) => assert.deepEqual(requestCheck(withRisks(text, heading)), {}, text);
const refuses = (text, pattern, heading) => assert.match(requestCheck(withRisks(text, heading)).error ?? 'accepted', pattern, text);
const NO_SECTION = /no "## Open risks" section with the word none, or a list or table/;
const THREE = '`'.repeat(3);

test('the word none passes in any letter case, with a period, bold, as a list item, or above a divider', () => {
  for (const text of ['none', 'None.', 'NONE', '**None.**', '- none', '* None.', 'none\n\n---', '- None known.', 'No open risks.', 'None.\n<!-- checked\ntwice -->']) passes(text);
  passes('none', '### OPEN Risks');
  assert.deepEqual(requestCheck(withRisks('None.').replaceAll('\n', '\r\n')), {}, 'CRLF');
});

test('a body without the section, or with only prose in it, is refused', () => {
  assert.match(requestCheck(TABLE).error, NO_SECTION);
  for (const text of ['', 'None, but Windows was not verified.', 'The import was not verified.', 'n/a', '| Risk | Owner |\n|---|---|']) refuses(text, NO_SECTION);
  refuses('none', NO_SECTION, '#### Open risks');
  refuses(`${THREE}\nnone\n${THREE}`, NO_SECTION);
  refuses(`${THREE}\n- a. Owner: me\n${THREE}`, NO_SECTION);
});

test('a listed risk needs an owner or a next step, and is named when it has neither', () => {
  passes('- Windows was not run. Owner: the release manager');
  passes('Known:\n\n1. Windows was not run. **Next step:** run the installer there\n2) Old data (owner: me)');
  passes('- Windows was not run.\n  - Owner: -\n  - Next step: run it\n- Old data\n\n  **Owner**: me');
  passes('- Windows was not run.\n\t- Owner: me');
  const error = requestCheck(withRisks('- Old data. Owner: me\n- `a.mjs` was not verified.\n- Slow start. Next: measure it')).error;
  assert.match(error, /^Open risks: risk "`a\.mjs` was not verified" has no owner and no next step\n/);
  assert.doesNotMatch(error, /Old data|Slow start|Request check:/);
  for (const value of ['', '-', 'TBD', 'n/a', 'none', 'unknown.', '**todo**']) {
    refuses(`- Windows. Owner: ${value}`, /risk "Windows" has no owner and no next step/);
    refuses(`- Windows (owner: ${value}, next step: ${value})`, /risk "Windows" has no owner and no next step/);
  }
  refuses('- Windows\n  1. Owner: tbd\n  2. Next step: -', /risk "Windows" has no owner and no next step/);
  refuses('- Windows was not run\n\nOwner: me', /risk "Windows was not run" has no owner/);
});

test('a table needs an owner or a next step in every row', () => {
  passes('| Risk | Owner |\n|---|---|\n| Windows | me |');
  passes('| # | Risk | Owner | Next step |\n|---|---|---|---|\n| 1 | Windows | - | run it |\n| 2 | Old data | me | |');
  refuses('| # | Risk | Owner | Next step |\n|---|---|---|---|\n| 1 | Windows | - | tbd |', /risk "Windows" has no owner and no next step/);
  refuses('| Risk | Impact |\n|---|---|\n| Windows | high |', /risk "Windows" has no owner/);
  refuses('| Risk | Owner |\n|---|---|\n| Windows | me |\n\n- Old data', /risk "Old data" has no owner/);
});

test('both problems are reported together, and the printed example is itself accepted', () => {
  const { error } = requestCheck('body\n');
  assert.match(error, /^Request check: the body has no/);
  assert.match(error, /^Open risks: the body has no/m);
  const example = error.split('\n').filter((l) => l.startsWith('- '));
  assert.equal(example.length, 2);
  passes(example.join('\n'));
  assert.deepEqual(requestCheck(TABLE, 'version bump'), { line: 'Request check waived: version bump' });
});

test('open refuses a body without open risks before the push, and the one waiver covers it', () => {
  const f = fixture([{ session: 'w1', state: 'verified' }]);
  using(f, () => {
    const origin = path.join(f.dir, 'origin.git');
    mkdirSync(f.repo);
    git(f.dir, 'init', '-q', '--bare', '-b', 'main', origin);
    git(f.repo, 'init', '-q', '-b', 'main');
    git(f.repo, 'commit', '-q', '--allow-empty', '-m', 'seed');
    git(f.repo, 'remote', 'add', 'origin', origin);
    git(f.repo, 'update-ref', 'refs/remotes/origin/main', 'main');
    git(f.repo, 'branch', 'p/w1');
    const file = path.join(f.dir, 'body.md');
    const open = (body, ...args) => {
      writeFileSync(file, body);
      return f.cli('open', 'w1', '--title', 'T', '--body-file', file, '--self-review', 'fixture', ...args);
    };
    const refused = open(TABLE);
    assert.equal(refused.code, 2, refused.out + refused.err);
    assert.match(refused.err, NO_SECTION);
    assert.match(refused.err, /--no-request-check "<reason>"/);
    assert.match(open(BODY.replace(/none\n$/, '- Windows was not run\n')).err, /risk "Windows was not run" has no owner/);
    assert.deepEqual([git(origin, 'for-each-ref', 'refs/heads'), f.calls()], ['', []]);
    const waived = open(TABLE, '--no-request-check', 'version bump');
    assert.equal(waived.code, 0, waived.out + waived.err);
  });
});

const read = (rel) => readFileSync(path.join(import.meta.dirname, '..', rel), 'utf8');

test('the template carries the section, and its unfilled placeholder is refused', () => {
  const template = read('templates/pull-request-template.md');
  const section = /^### Open risks\n[^]*?(?=^## )/m.exec(template)?.[0] ?? '';
  assert.match(requestCheck(`${TABLE}\n${section}`).error, NO_SECTION);
  assert.match(section, /Owner:[^]*Next step:/);
});

test('the skill asks for one fresh look at visible or audible work before the done message', () => {
  const rule = read('skills/vivera-ship/SKILL.md').split('\n').find((l) => l.startsWith('- Fresh Look:')) ?? '';
  for (const part of ['page, image, slide, video, or audio', 'did not make it', 'once', 'full size', 'state the owner will see', 'before the done message', 'only the request and the artifact', 'every empty area, also inside each card, column, and row', 'was not looked at', 'references/01-engineering-gates.md']) {
    assert.ok(rule.includes(part), part);
  }
  const detail = read('skills/vivera-ship/references/01-engineering-gates.md').split('### Fresh Look\n')[1]?.split('\n### ')[0] ?? '';
  for (const part of ['signed in, real data, real length', 'empty area, also inside each card, column, and row', "never the maker's summary", 'every leak or gap', 'or says none', 'no second round unless', 'was not looked at', 'explicit user request', 'unmeasured']) {
    assert.ok(detail.includes(part), part);
  }
});
