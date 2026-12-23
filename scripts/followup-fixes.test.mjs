import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'followup-fixes.mjs');
const ENV = {
  ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_CEILING_DIRECTORIES: os.tmpdir(),
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
};
const OCT = ['--since', '2026-10-01', '--until', '2026-10-10', '--base', 'main'];

let root;
let repo;
let fixSha;

function git(date, ...args) {
  const at = `${date}T12:00:00+0000`;
  const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8', env: { ...ENV, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at } });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

function commit(date, message, files) {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
    fs.writeFileSync(path.join(repo, name), text);
  }
  git(date, 'add', '-A');
  git(date, 'commit', '-q', '-m', message);
  return git(date, 'rev-parse', 'HEAD');
}

// One pull request: a branch with its commits, merged the way GitHub does it.
function pr(n, date, commits) {
  git(date, 'switch', '-q', '-c', `pr${n}`);
  const shas = commits.map(([message, files]) => commit(date, message, files));
  git(date, 'switch', '-q', 'main');
  git(date, 'merge', '-q', '--no-ff', '-m', `Merge pull request #${n} from x/pr${n}`, `pr${n}`);
  return shas.at(-1);
}

const lines = (n, tag) => Array.from({ length: n }, (_, i) => `const ${tag}${i} = ${i};\n`).join('');

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'followup-fixes-'));
  repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  git('2026-09-01', 'init', '-q', '-b', 'main');
  commit('2026-09-01', 'init', { 'README.md': 'x\n' });
  // PR1 has a bug that PR2 fixes 3 days later. A removed SQL comment reads like a diff header.
  pr(1, '2026-10-02', [['feat: a', { 'src/my file.sql': '-- a/src/other.mjs\nselect 1;\nselect 2;\n', 'src/a.mjs': 'export const a = 1;\nexport const b = 2;\n' }]]);
  // PR3 is never touched again.
  pr(3, '2026-10-03', [['feat: b', { 'src/b.mjs': lines(150, 'b') }]]);
  // PR4 repairs its own line before it lands.
  pr(4, '2026-10-03', [['feat: c', { 'src/c.mjs': 'export const c = 1;\n' }], ['fix: c', { 'src/c.mjs': 'export const c = 2;\n' }]]);
  // PR5 is fixed by PR8, 20 days later.
  pr(5, '2026-10-04', [['feat: d', { 'src/d.mjs': lines(500, 'd') }]]);
  fixSha = pr(2, '2026-10-05', [['fix(a): off by one\n\nFixes: #1', { 'src/my file.sql': 'select 1;\nselect 3;\n', 'src/a.mjs': 'export const a = 1;\nexport const b = 3;\n' }]]);
  // Neither a docs-only pull request nor a later change that is no fix counts.
  pr(6, '2026-10-06', [['docs: readme', { 'README.md': 'y\n' }]]);
  pr(7, '2026-10-12', [['feat: b again', { 'src/b.mjs': lines(149, 'b') }]]);
  // A fix pushed straight to the base belongs to no pull request.
  commit('2026-10-13', 'fix: b', { 'src/b.mjs': lines(140, 'b') });
  pr(8, '2026-10-24', [['fix: d', { 'src/d.mjs': lines(499, 'd') }]]);
  // PR10 is a squash merge that fixes PR9, another squash merge.
  commit('2026-11-01', 'feat: e (#9)', { 'src/e.mjs': 'export const e = 1;\n' });
  commit('2026-11-02', 'fix: e (#10)', { 'src/e.mjs': 'export const e = 2;\n' });
  // PR12 moves a submodule that PR11 added: a path git cannot blame.
  for (const [message, sha] of [['feat: lib (#11)', fixSha], ['fix: lib (#12)', git('2026-11-03', 'rev-parse', 'HEAD')]]) {
    git('2026-11-03', 'update-index', '--add', '--cacheinfo', `160000,${sha},vendor/lib`);
    git('2026-11-03', 'commit', '-q', '-m', message);
  }
});

afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

function run(...args) {
  const r = spawnSync(process.execPath, [SCRIPT, '--repo', repo, ...args], { cwd: root, env: ENV, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
const json = (...args) => {
  const r = run(...args, '--json');
  expect(r.err).toBe('');
  expect(r.code).toBe(0);
  return JSON.parse(r.out);
};

describe('counting', () => {
  test('only a later fix from another pull request within 14 days is a follow-up fix', () => {
    const j = json(...OCT);
    expect(j.pairs.map(({ pr, fixCommit, fixPr, days }) => ({ pr, fixCommit, fixPr, days }))).toEqual([{ pr: 1, fixCommit: fixSha, fixPr: 2, days: 3 }]);
    // PR 1, 2, 3, 4, and 5; PR6 changed no code and PR7 landed after the window.
    expect(j.codePrs).toBe(5);
    expect(j.prsWithFollowupFix).toBe(1);
    expect(j.percent).toBe(20);
    expect(j.fixesTrailers).toBe(1);
  });

  test('a longer --days reaches the fix after 20 days', () => {
    const j = json(...OCT, '--days', '20');
    expect(j.pairs.map((p) => [p.pr, p.fixPr, p.days])).toEqual([[1, 2, 3], [5, 8, 20]]);
    expect(j.percent).toBe(40);
  });

  test('pull requests are split by changed code lines', () => {
    expect(json(...OCT).bySize).toEqual([
      { lines: 'up to 100', codePrs: 3, prsWithFollowupFix: 1, percent: 33.3 },
      { lines: '101 to 400', codePrs: 1, prsWithFollowupFix: 0, percent: 0 },
      { lines: 'above 400', codePrs: 1, prsWithFollowupFix: 0, percent: 0 },
    ]);
  });

  test('squash merges count as pull requests', () => {
    const j = json('--since', '2026-11-01', '--until', '2026-11-01', '--base', 'main');
    expect(j.pairs.map((p) => [p.pr, p.fixPr, p.days])).toEqual([[9, 10, 1]]);
  });

  test('a fix that moves a submodule is skipped, not a crash', () => {
    expect(json('--since', '2026-11-03', '--until', '2026-11-03', '--base', 'main').pairs).toEqual([]);
  });

  test('a subdirectory as --repo gives the same result', () => {
    const r = spawnSync(process.execPath, [SCRIPT, '--repo', path.join(repo, 'src'), ...OCT, '--json'], { cwd: root, env: ENV, encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout).prsWithFollowupFix).toBe(1);
  });
});

describe('report', () => {
  test('text output names the counts and says it is a heuristic', () => {
    const r = run(...OCT);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/code PRs merged +5\n/);
    expect(r.out).toMatch(/with a follow-up fix within 14 days +1 \(20%\)\n/);
    expect(r.out).toMatch(/up to 100 changed code lines +1 of 3 \(33\.3%\)\n/);
    expect(r.out).toMatch(/Fixes: trailers +1\n/);
    expect(r.out.match(/heuristic/g)).toHaveLength(1);
    expect(r.out).not.toContain('incomplete');
  });

  test('a follow-up window that ends after the newest commit is called incomplete', () => {
    const r = run('--since', '2026-10-01', '--until', '2026-10-25', '--base', 'main');
    expect(r.code).toBe(0);
    expect(r.out).toContain('incomplete follow-up window');
  });

  test('no code pull request prints n/a, not 0%', () => {
    const none = ['--since', '2026-10-06', '--until', '2026-10-06', '--base', 'main'];
    const r = run(...none);
    expect(r.code).toBe(0);
    expect(r.out).toContain('0 (n/a)');
    expect(r.out).not.toContain('%');
    expect(json(...none).percent).toBeNull();
  });
});

describe('exit codes', () => {
  test.each([
    ['no window', []],
    ['an impossible date', ['--since', '2026-02-30', '--until', '2026-03-01']],
    ['a window that ends before it starts', ['--since', '2026-10-02', '--until', '2026-10-01']],
    ['zero days', [...OCT, '--days', '0']],
    ['an unknown flag', [...OCT, '--nope']],
    ['an option-like base', ['--since', '2026-10-01', '--until', '2026-10-10', '--base=--output=x']],
  ])('%s exits 2', (_, args) => {
    const r = run(...args);
    expect(r.code).toBe(2);
    expect(r.err).toContain('usage:');
  });

  test('a git failure exits 1 and prints no counts', () => {
    const r = run('--since', '2026-10-01', '--until', '2026-10-10', '--base', 'no-such-ref');
    expect(r.code).toBe(1);
    expect(r.out).toBe('');
    expect(r.err).toContain('followup-fixes:');
  });
});
