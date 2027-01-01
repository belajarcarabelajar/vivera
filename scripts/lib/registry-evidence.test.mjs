import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeReceipt } from './gate-receipt.mjs';
import { bodyWithReview, codeLines, gateLine, gateRefusal, prCodeLines, reviewEvidence, sizeEvidence } from './registry-evidence.mjs';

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
const session = (extra) => ({ session: 's1', worktree: '/not/mounted', branch: 'work', base: 'main', ...extra });
const refusal = (waiver) => gateRefusal(session(), { repo, waiver });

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
    const lines = refusal().join('\n');
    expect(lines).toContain('gate:cloud');
    expect(lines).toContain('ci:targeted');
    expect(lines).toContain('--gate-waiver');
  });

  test('a red or dirty receipt is refused, a green one passes', () => {
    const base = { sha: git('rev-parse', 'HEAD'), base: 'origin/main', waived: [], source: 'local' };
    writeReceipt(repo, { ...base, code: 1, dirty: false });
    expect(refusal()).not.toBeNull();
    writeReceipt(repo, { ...base, code: 0, dirty: true });
    expect(refusal()).not.toBeNull();
    writeReceipt(repo, { ...base, base: 'HEAD', code: 0, dirty: false });
    expect(refusal().join(' ')).toContain('compared with HEAD, not origin/main');
    writeReceipt(repo, { ...base, code: 0, dirty: false });
    expect(refusal()).toBeNull();
  });

  test('a commit after the green gate is refused again', () => {
    put('src/b.mjs', 'x\n');
    commit('two');
    expect(refusal()).not.toBeNull();
  });

  test('a waiver needs a reason', () => {
    expect(refusal('runner is down')).toBeNull();
    expect(refusal('  ')).not.toBeNull();
  });

  test('a repository without receipt support is not held to one', () => {
    git('branch', 'plain', git('commit-tree', git('mktree', '--missing'), '-m', 'no receipt support'));
    expect(gateRefusal(session({ branch: 'plain' }), { repo })).toBeNull();
    expect(gateLine(session({ branch: 'plain' }), repo)).toBeNull();
  });

  test('a waiver is for a gate that did not run: a red one is still refused', () => {
    writeReceipt(repo, { sha: git('rev-parse', 'work'), base: 'origin/main', code: 1, dirty: false, waived: [], source: 'local' });
    expect(refusal('runner is down')?.join('\n')).toContain('exited 1');
    fs.rmSync(path.join(repo, '.git/vivera-gate'), { recursive: true });
    expect(refusal('runner is down')).toBeNull();
  });

  test('the body line names the gate, its waived suites, or the waiver', () => {
    const waiver = session({ gate_waiver: 'runner is down' });
    expect(gateLine(waiver, repo)).toContain('Gate waived: runner is down (no gate receipt');
    writeReceipt(repo, { sha: git('rev-parse', 'work'), base: 'origin/main', code: 0, dirty: false, source: 'cloud', waived: [{ suite: 'eval', reason: 'no budget' }] });
    expect(gateLine(waiver, repo)).toMatch(/^Gate: green at [0-9a-f]{12} \(cloud\), eval waived: no budget$/);
  });
});

describe('open needs a review or a stated reason for none', () => {
  const ask = (o) => reviewEvidence({ cwd: repo, branch: 'work', base: 'main', ...o });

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

  test('a review of a commit that is already on the base is an error', () => {
    expect(ask({ review: `correct@${git('rev-parse', 'main')}` }).error).toContain('already on main');
  });

  test('commits added after the review are counted in the line', () => {
    expect(ask({ review: `correct@${first}` }).line).toContain('1 commit(s) added after the review');
    expect(ask({ review: `correct@${git('rev-parse', 'work')}` }).line).not.toContain('after the review');
  });

  describe('a self-review covers a small change only', () => {
    // A branch off main with `n` changed code lines, plus tests and docs that do not count.
    const sized = (n) => {
      git('checkout', '-q', '-b', `size-${n}`, 'main');
      put('src/s.mjs', 'x\n'.repeat(n));
      put('src/s.test.mjs', 'x\n'.repeat(900));
      put('docs/s.md', 'x\n'.repeat(900));
      commit(`size ${n}`);
      git('checkout', '-q', 'work');
      return `size-${n}`;
    };

    test('50 changed code lines pass, 51 are refused with both ways forward', () => {
      expect(ask({ selfReview: 'one function', branch: sized(50) })).toEqual({ line: 'No independent review: one function' });
      const { error, line } = ask({ selfReview: 'one function', branch: sized(51) });
      expect(line).toBeUndefined();
      expect(error).toContain('at most 50 changed code lines and this change has 51');
      expect(error).toContain('--review correct@<sha>');
      expect(error).toContain('--owner-waiver');
    });

    test('the words of the owner allow a larger one and stay in the line', () => {
      expect(ask({ selfReview: 'urgent', ownerWaiver: 'ship it,\nI read it' }).line)
        .toBe('No independent review: urgent (402 changed code lines, allowed by the owner: "ship it, I read it")');
      for (const ownerWaiver of [' ', true]) expect(ask({ selfReview: 'urgent', ownerWaiver }).error).toContain('--owner-waiver');
      expect(ask({ ownerWaiver: 'ship it' }).error).toContain('--self-review');
    });

    test('a size git cannot count is refused, never taken as small', () => {
      expect(ask({ selfReview: 'small', base: 'origin/gone' }).error).toContain('cannot count the changed lines against origin/gone');
    });

    test('an independent review has no size limit', () => {
      expect(ask({ review: `correct@${git('rev-parse', 'work')}` }).line).toContain('Independent review: correct');
    });
  });

  test('the body keeps the author file untouched and gains the record', () => {
    const file = path.join(dir, 'body.md');
    fs.writeFileSync(file, '# Body\n');
    const out = bodyWithReview(file, ['No independent review: one-line fix', 'Gate: green']);
    expect(fs.readFileSync(out, 'utf8')).toContain('## Review record\n\n- No independent review: one-line fix\n- Gate: green\n');
    expect(fs.readFileSync(file, 'utf8')).toBe('# Body\n');
  });
});

describe('open takes at most 400 changed code lines', () => {
  const size = (lines, waiver) => sizeEvidence({ lines, waiver, base: 'origin/main' });

  test('tests and docs are not code', () => {
    expect(codeLines(repo, 'main', 'work')).toBe(402);
    expect(prCodeLines(repo, 'main', 'work')).toBe(402);
  });

  test('the size leaves out config and a pure move, and counts source in any folder', () => {
    git('checkout', '-q', '-b', 'moved-base', 'main');
    put('src/long.mjs', 'x\n'.repeat(300));
    commit('long file');
    git('checkout', '-q', '-b', 'moved');
    git('mv', 'src/long.mjs', 'src/renamed.mjs');
    put('config/a.yaml', 'x\n'.repeat(500));
    put('data/seed.json', 'x\n'.repeat(500));
    commit('move and config');
    expect(prCodeLines(repo, 'moved-base', 'moved')).toBe(0);
    put('packages/data/src/repo.ts', 'x\n'.repeat(7));
    put('app/plans/page é.tsx', 'x\n'.repeat(5));
    commit('twelve lines');
    git('checkout', '-q', 'work');
    expect(prCodeLines(repo, 'moved-base', 'moved')).toBe(12);
    expect(prCodeLines(repo, 'origin/gone', 'moved')).toBeNull();
  });

  test('400 pass without a line in the body, 401 are refused with both ways forward', () => {
    expect(size(400)).toEqual({});
    const { error, line } = size(401);
    expect(line).toBeUndefined();
    expect(error).toContain('at most 400 changed code lines and this change has 401');
    expect(error).toContain('--depends-on');
    expect(error).toContain('a part built on an unmerged one counts the lines of both');
    expect(error).toContain('--size-waiver');
  });

  test('the words of the owner allow a larger one and stay in the line', () => {
    expect(size(401, 'keep it\nwhole')).toEqual({ line: 'Size: 401 changed code lines, above the limit of 400, allowed by the owner: "keep it whole"' });
    for (const empty of [' ', true]) expect(size(401, empty).error).toContain('--size-waiver');
    expect(size(400, 'keep it whole')).toEqual({});
  });

  test('a size git cannot count is refused, with a waiver too', () => {
    for (const waiver of [undefined, 'keep it whole']) expect(size(null, waiver).error).toContain('cannot count the changed lines against origin/main');
  });
});
