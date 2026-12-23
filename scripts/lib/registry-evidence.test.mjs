import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeReceipt } from './gate-receipt.mjs';
import { bodyWithReview, codeLines, gateRefusal, reviewEvidence, sizeWarning } from './registry-evidence.mjs';

let dir;
let repo;
let first;
const git = (...a) => {
  const r = spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
};
const put = (rel, body) => {
  fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
  fs.writeFileSync(path.join(repo, rel), body);
};
const commit = (msg) => { git('add', '-A'); git('commit', '-qm', msg); return git('rev-parse', 'HEAD'); };
const session = () => ({ session: 's1', worktree: repo, base: 'main' });

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'registry-evidence-'));
  repo = path.join(dir, 'repo');
  fs.mkdirSync(repo);
  git('init', '-q', '-b', 'main');
  put('scripts/lib/gate-receipt.mjs', '// marks a repository whose gate writes receipts\n');
  commit('base');
  git('checkout', '-q', '-b', 'work');
  put('src/a.mjs', 'x\n'.repeat(401));
  put('src/a.test.mjs', 'x\n'.repeat(900));
  put('docs/a.md', 'x\n'.repeat(900));
  first = commit('one');
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('verified needs a green gate receipt for the head commit', () => {
  test('no receipt is refused and names both gates and the waiver', () => {
    const lines = gateRefusal(session()).join('\n');
    expect(lines).toContain('gate:cloud');
    expect(lines).toContain('ci:targeted');
    expect(lines).toContain('--gate-waiver');
  });

  test('a red or dirty receipt is refused, a green one passes', () => {
    const base = { sha: git('rev-parse', 'HEAD'), base: 'origin/main', waived: [], source: 'local' };
    writeReceipt(repo, { ...base, code: 1, dirty: false });
    expect(gateRefusal(session())).not.toBeNull();
    writeReceipt(repo, { ...base, code: 0, dirty: true });
    expect(gateRefusal(session())).not.toBeNull();
    writeReceipt(repo, { ...base, base: 'HEAD', code: 0, dirty: false });
    expect(gateRefusal(session()).join(' ')).toContain('compared with HEAD, not origin/main');
    writeReceipt(repo, { ...base, code: 0, dirty: false });
    expect(gateRefusal(session())).toBeNull();
  });

  test('a commit after the green gate is refused again', () => {
    put('src/b.mjs', 'x\n');
    commit('two');
    expect(gateRefusal(session())).not.toBeNull();
  });

  test('a waiver needs a reason', () => {
    expect(gateRefusal(session(), { waiver: 'runner is down' })).toBeNull();
    expect(gateRefusal(session(), { waiver: '  ' })).not.toBeNull();
  });

  test('a repository without receipt support is not held to one', () => {
    const other = fs.mkdtempSync(path.join(dir, 'other-'));
    expect(gateRefusal({ session: 's2', worktree: other })).toBeNull();
  });
});

describe('open needs a review or a stated reason for none', () => {
  const ask = (o) => reviewEvidence({ cwd: repo, branch: 'work', ...o });

  test('neither, both, a bad shape and a negative verdict are errors', () => {
    expect(ask({}).error).toContain('--self-review');
    expect(ask({ review: `correct@${first}`, selfReview: 'x' }).error).toContain('not both');
    expect(ask({ review: 'looks good' }).error).toContain('looks good');
    expect(ask({ review: `not-correct@${first}` }).error).toContain('not-correct');
    expect(ask({ selfReview: ' ' }).error).toContain('--self-review');
  });

  test('a commit that is not on the branch is an error', () => {
    expect(ask({ review: 'correct@' + 'a'.repeat(40) }).error).toContain('is not on work');
  });

  test('commits added after the review are counted in the line', () => {
    expect(ask({ review: `correct@${first}` }).line).toContain('1 commit(s) added after the review');
    expect(ask({ review: `correct@${git('rev-parse', 'work')}` }).line).not.toContain('after the review');
  });

  test('the body keeps the author file untouched and gains the record', () => {
    const file = path.join(dir, 'body.md');
    fs.writeFileSync(file, '# Body\n');
    const out = bodyWithReview(file, 'No independent review: one-line fix');
    expect(fs.readFileSync(out, 'utf8')).toContain('## Review record\n\n- No independent review: one-line fix');
    expect(fs.readFileSync(file, 'utf8')).toBe('# Body\n');
  });
});

describe('size warning', () => {
  test('tests and docs are not code, and only more than 400 lines warns', () => {
    const n = codeLines(repo, 'main', 'work');
    expect(n).toBe(402);
    expect(sizeWarning(n)).toContain('402 changed code lines');
    expect(sizeWarning(400)).toBeNull();
    expect(sizeWarning(null)).toBeNull();
  });
});
