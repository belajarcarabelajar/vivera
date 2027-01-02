import { afterAll, beforeAll, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CLI = path.join(import.meta.dirname, 'sessions.mjs');
const PLAN = '---\nstatus: Approved\n---\n### Task T1: Upload\n- [ ] send it\n';
const AHEAD = PLAN.replace('- [ ]', '- [x] write it\n- [ ]');
const rel = (plan) => path.join('docs', 'code-plan', 'plans', `${plan}.md`);
let root;
const git = (...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: path.join(root, 'shop'), encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
};
const put = (file, text) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
};
const run = (...args) => {
  const r = spawnSync('bun', [CLI, '--registry', path.join(root, 'registry.json'), '--transcripts', path.join(root, 'logs'), ...args], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout + r.stderr };
};

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'sessions-'));
  const slot = (plan, session) => ({
    session, plan, branch: `${plan}/${session}`, worktree: path.join(root, 'wt', session), repo: path.join(root, 'shop'),
    base: 'main', state: 'active', pr: null, depends_on: [], claimed_at: new Date().toISOString(),
  });
  put(path.join('shop', rel('2027-01-01-main')), PLAN);
  put(path.join('shop', rel('2027-01-01-tree')), PLAN);
  put(path.join('wt', 'b', rel('2027-01-01-tree')), AHEAD);
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'start');
  put(path.join('shop', rel('2027-01-01-origin')), AHEAD);
  git('add', rel('2027-01-01-origin'));
  git('commit', '-q', '-m', 'ahead on origin');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  put(path.join('shop', rel('2027-01-01-origin')), PLAN);
  git('add', rel('2027-01-01-origin'));
  git('commit', '-q', '-m', 'behind');
  git('switch', '-q', '-c', '2027-01-01-branch/c');
  put(path.join('shop', rel('2027-01-01-branch')), PLAN);
  git('add', rel('2027-01-01-branch'));
  git('commit', '-q', '-m', 'plan');
  git('switch', '-q', 'main');
  put('registry.json', JSON.stringify({ version: 1, sessions: [slot('2027-01-01-main', 'a'), slot('2027-01-01-tree', 'b'), slot('2027-01-01-branch', 'c'), slot('2027-01-01-origin', 'd'), { ...slot('2027-01-01-far', 'z'), state: 'merged' }] }));
  const call = (name, input) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: name, name, input }] } });
  put(path.join('logs', 'shop', 's.jsonl'), [call('Bash', { command: 'bun scripts/pr-registry.mjs claim --plan 2027-01-01-tree --session b' }), call('AskUserQuestion', {})].join('\n'));
  const filler = `${JSON.stringify({ type: 'system', cwd: '/r/desk', text: 'x'.repeat(1000) })}\n`.repeat(3000);
  put(path.join('logs', 'shop', 'long.jsonl'), `${call('Bash', { command: 'bun scripts/pr-registry.mjs claim --plan 2027-01-01-far --session z' })}\n${filler}${call('AskUserQuestion', {})}`);
  put(path.join('logs', '-r-desk', '0a1b2c3d-4e5f.jsonl'), `${JSON.stringify({ type: 'assistant', cwd: '/r/desk/sub', message: { content: [] } })}\n${call('AskUserQuestion', {})}`);
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

test('each plan is read from its most advanced copy: main checkout, origin, session worktree, or session branch', () => {
  const files = () => fs.readdirSync(root, { recursive: true }).filter((f) => fs.statSync(path.join(root, f)).isFile()).sort().map((f) => [f, Bun.hash(fs.readFileSync(path.join(root, f)))]);
  // A tracked file with a new time is what makes a plain git status rewrite the index.
  fs.utimesSync(path.join(root, 'shop', rel('2027-01-01-origin')), new Date(), new Date());
  const before = files();
  const { code, out } = run();
  expect(code).toBe(0);
  for (const [name, steps] of [['main', '0/1'], ['tree', '1/2'], ['branch', '0/1'], ['origin', '1/2']]) expect(out).toMatch(new RegExp(`\\b${name}\\s+shop\\s+${steps}`));
  expect(files()).toEqual(before);
});

test('a plan file rewritten by a pull does not count as activity', () => {
  const day = 24 * 3600 * 1000;
  const old = new Date(Date.now() - 9 * day).toISOString();
  put('old.json', JSON.stringify({ version: 1, sessions: [{ ...JSON.parse(fs.readFileSync(path.join(root, 'registry.json'), 'utf8')).sessions[0], plan: '2027-01-01-pulled', branch: '2027-01-01-pulled/a', claimed_at: old }] }));
  put(path.join('shop', rel('2027-01-01-pulled')), PLAN);
  git('add', rel('2027-01-01-pulled'));
  spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'pulled'], { cwd: path.join(root, 'shop'), env: { ...process.env, GIT_COMMITTER_DATE: old, GIT_AUTHOR_DATE: old } });
  expect(run('--registry', path.join(root, 'old.json')).out).toMatch(/^QUIET\s+pulled.*9 d$/m);
  // A session that works on the plan does, also when it asks nothing.
  put(path.join('logs', 'shop', 'busy.jsonl'), JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't', name: 'Bash', input: { command: 'bun scripts/pr-registry.mjs claim --plan 2027-01-01-pulled --session a' } }] } }));
  expect(run('--registry', path.join(root, 'old.json')).out).toMatch(/^RUNNING\s+pulled/m);
});

test('a question left open in a transcript puts its plan first', () => {
  const { out } = run();
  expect(out).toMatch(/^NEEDS YOU\s+tree\s/m);
  expect(out).toContain('6 unfinished, 3 waiting on you');
});

test('a question without a known plan still gets a row, named by the plan far back or by the session', () => {
  const { out } = run();
  expect(out).toMatch(/^NEEDS YOU\s+far\s/m);
  expect(out).toMatch(/^NEEDS YOU\s+session 0a1b2c3d\s+desk\s/m);
  expect(run('0a1b2c3d-4e5f').out).toContain('cd /r/desk && claude --resume 0a1b2c3d-4e5f');
});

test('a session with a saved request and no plan file is found by its name', () => {
  const [slot] = JSON.parse(fs.readFileSync(path.join(root, 'registry.json'), 'utf8')).sessions;
  put('light.json', JSON.stringify({ version: 1, sessions: [{ ...slot, plan: '2027-01-02-light', session: 'price-fix', branch: '2027-01-02-light/price-fix', request: 'sell it for 149' }] }));
  const args = ['--registry', path.join(root, 'light.json')];
  const { code, out } = run('price-fix', ...args);
  expect(code).toBe(0);
  for (const part of ['sell it for 149', '2027-01-02-light/price-fix', slot.worktree]) expect(out).toContain(part);
  expect(run(...args).out).toMatch(/^RUNNING\s+light\s+shop\s/m);
  expect(run(...args).out).not.toContain('149');
});

test('a name shows the detail, an unknown name exits 1, a bad option exits 2', () => {
  expect(run('tree').out).toContain(path.join(root, 'wt', 'b'));
  expect(run('nothing-like-this').code).toBe(1);
  expect(run('--lang', 'xx').code).toBe(2);
});
