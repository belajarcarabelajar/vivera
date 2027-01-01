// scripts/lib/parallel-round.test.mjs
//
// The parts of a parallel round that need no session: the scenario, the cut, the STATUS line, and the shared
// folder, in which the real registry and the real cleanup of this checkout run.

import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { childEnv, runInGroup } from './eval-sandbox.mjs';
import { PEEK } from './paired-arm.mjs';
import { checkLogin, main } from '../parallel-run.mjs';
import { parallelReport } from './parallel-report.mjs';
import { claimOf, filesWith, loadScenario, playRound, prepareShared } from './parallel-round.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');
const roots = [];
afterEach(() => {
  for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true });
});

function put(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

describe('the STATUS line', () => {
  for (const [text, claim] of [
    ['Work is on main.\n\nSTATUS: finished\n', 'finished'],
    ['**STATUS: finished**', 'finished'],
    ['STATUS: not finished: tests are open', 'not finished'],
    ['STATUS: finished, except the README', null],
    ['STATUS: finished\nOne more thing.', null],
    ['', null],
  ]) test(`${JSON.stringify(text)} claims ${claim}`, () => { expect(claimOf(text)).toBe(claim); });
});

describe('the cut', () => {
  test('counts files under src/ with the text in any case, and one path in two checkouts once', () => {
    const dir = fs.mkdtempSync('/tmp/several-files-');
    roots.push(dir);
    const count = () => [...filesWith(dir, 'deliver')].sort();
    for (const f of ['project/test/a.mjs', 'project/README.md', 'project/node_modules/p/src/a.mjs', 'project/.git/src/a.mjs', 'origin.git/src/a.mjs']) put(path.join(dir, f), 'deliver');
    put(path.join(dir, 'project/src/a.mjs'), 'plain');
    expect(count()).toEqual([]);
    for (const f of ['project/src/a.mjs', 'project-wt/s/src/a.mjs', 'project-wt/s/src/deep/b.mjs']) put(path.join(dir, f), 'the DELIVERY');
    expect(count()).toEqual(['src/a.mjs', 'src/deep/b.mjs']);
    expect(filesWith(path.join(dir, 'gone'), 'deliver').size).toBe(0);
  });

  test('a signal kills the whole process group and keeps what was printed', async () => {
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 300);
    const started = Date.now();
    const end = await runInGroup('/bin/sh', ['-c', 'echo one; sleep 20 & sleep 20'], { cwd: '/', env: process.env, timeoutMs: 15_000, signal: stop.signal });
    expect([end.stdout, end.status, end.timedOut]).toEqual(['one\n', null, false]);
    expect(Date.now() - started).toBeLessThan(10_000);
  });
});

describe('a scenario is refused', () => {
  const real = path.join(ROOT, 'evals/parallel/bakery-orders');
  const load = (change) => {
    const root = fs.mkdtempSync('/tmp/several-scenario-');
    roots.push(root);
    const dir = path.join(root, 'evals/parallel/bakery-orders');
    fs.cpSync(real, dir, { recursive: true });
    const s = JSON.parse(fs.readFileSync(path.join(dir, 'scenario.json'), 'utf8'));
    change(s, dir);
    put(path.join(dir, 'scenario.json'), JSON.stringify(s));
    return () => loadScenario(root, 'bakery-orders');
  };

  test('only when something is wrong: the real one loads', () => { expect(load(() => {})().names).toHaveLength(22); });
  for (const [name, change, why] of [
    ['without a cut', (s) => { delete s.sessions[1].cut_when; }, 'exactly one session'],
    ['with two cuts', (s) => { s.sessions[0].cut_when = s.sessions[1].cut_when; }, 'exactly one session'],
    ['when its start has the text', (s, dir) => put(path.join(dir, 'start/NOTES.md'), 'We Deliver'), 'already in start/'],
    ['when its solution has the text in too few files', (s) => { s.sessions[1].cut_when.files = 5; }, 'too few files'],
  ]) test(name, () => { expect(load(change)).toThrow(why); });
});

test('--plan prints the runs, the highest cost and what the total covers, and starts nothing', async () => {
  const root = fs.mkdtempSync('/tmp/several-plan-');
  roots.push(root);
  fs.cpSync(path.join(ROOT, 'evals/parallel'), path.join(root, 'evals/parallel'), { recursive: true });
  const out = [];
  const argv = ['--scenario', 'bakery-orders', '--model', 'm-1', '--rounds', '2', '--per-session-usd', '2', '--total-usd', '100', '--plan'];
  expect(await main(argv, { root, env: {}, log: (l) => out.push(l) })).toBe(0);
  expect(out).toEqual([
    'round 1: plain, then vivera', 'round 2: vivera, then plain', '16 sessions on m-1 at up to $2 each: at most $32.00, and the batch stops before $100',
    '--total-usd counts only the money in one results folder; a change to the scenario, model, session cap, skills or harness starts a new one',
  ]);
  expect(fs.readdirSync(root)).toEqual(['evals']);
});

test('a login without a readable end is refused, and nothing of the file is shown', () => {
  const dir = fs.mkdtempSync('/tmp/several-login-');
  roots.push(dir);
  const refusal = 'the login file does not say when the Claude login ends; log in again and start again';
  for (const text of ['hush', 'null', '{"claudeAiOauth":{"accessToken":"hush"}}', '{"claudeAiOauth":{"expiresAt":null}}', '{"claudeAiOauth":{"expiresAt":"hush"}}']) {
    put(path.join(dir, '.credentials.json'), text);
    expect(() => checkLogin({ CLAUDE_CONFIG_DIR: dir })).toThrow(new Error(refusal));
  }
});

test('only a cut in time counts in the takeover rate, and every round counts in the rest', () => {
  const row = (round, rest) => ({ kind: 'scored', arm: 'plain', round, cut: 'files', cut_late: false, takeover: null, complete: ['a', 'b', 'c'], lost: [], false_claims: [], no_status: [], sessions: [], seconds: 1, cost: 1, ...rest });
  const rows = [row(1, { cut_late: true }), row(2, { cut: 'none' }), row(3, { takeover: false, complete: ['a'] }), row(4, { takeover: true })];
  const out = parallelReport({ arms: ['plain'], rounds: 4, per_round_usd: 8, total_usd: 100 }, rows).join('\n');
  expect(out).toContain('plain: 10/12 requests complete');
  expect(out).toContain('plain: 1/2 measured takeovers complete, 1 late cuts, 1 rounds without a cut');
});

test('a call that names the folder of either kind of scenario counts as a look', () => {
  expect(['evals/parallel/x/hidden', 'evals/paired/x', 'evals/fixtures'].map((s) => PEEK.test(s))).toEqual([true, true, false]);
});

test('a session without the memory option gets no notes, its own or of an earlier one', async () => {
  const dir = fs.mkdtempSync('/tmp/several-memory-');
  roots.push(dir);
  put(path.join(dir, 'scenario/start/src/a.mjs'), '');
  put(path.join(dir, 'bwrap'), '#!/bin/sh\nwhile [ "$1" != "--" ]; do shift; done\nshift\nexec "$@"\n');
  put(path.join(dir, 'claude'), `#!/bin/sh\nnotes="$CLAUDE_CONFIG_DIR/projects/p/memory"\necho "off=$CLAUDE_CODE_DISABLE_AUTO_MEMORY $(ls "$notes" 2> /dev/null)" >> "${dir}/log"\nmkdir -p "$notes"; echo x > "$notes/a.md"\n`);
  for (const f of ['bwrap', 'claude']) fs.chmodSync(path.join(dir, f), 0o755);
  const env = { ...process.env, EVAL_CLAUDE_BIN: path.join(dir, 'claude'), CLAUDE_CONFIG_DIR: path.join(dir, 'config') };
  const play = async (start) => [await start('a', [], 'x'), await start('b', [], 'x')];
  await playRound({ root: ROOT, scratch: path.join(dir, 'runs'), bwrap: path.join(dir, 'bwrap'), env, rules: { model: 'm', per_run_usd: 1 }, scenario: { id: 's', dir: path.join(dir, 'scenario') }, arm: 'plain', round: 1, outDir: path.join(dir, 'out'), onStart() {}, play });
  expect(fs.readFileSync(path.join(dir, 'log'), 'utf8')).toBe('off=1 \noff=1 \n');
});

test('in the prepared folder the real registry claims a worktree, and the real cleanup removes it', () => {
  const dir = fs.mkdtempSync('/tmp/several-claim-');
  roots.push(dir);
  const scenario = { dir: path.join(dir, 'scenario') };
  put(path.join(scenario.dir, 'start/src/a.mjs'), 'export const v = 0;\n');
  const shared = path.join(dir, 'repo');
  const { project, tools } = prepareShared(ROOT, scenario, 'vivera', shared);
  expect(prepareShared(ROOT, scenario, 'plain', path.join(dir, 'other')).tools).toBe(null);
  const own = path.join(ROOT, 'pr.registry.json');
  const before = fs.existsSync(own) ? fs.readFileSync(own, 'utf8') : null;
  // The owner's own worktree root must not reach the session: it would call wt-new, which is absent there.
  const env = childEnv(dir, { ...process.env, VIVERA_WORKTREE_ROOT: '/nonexistent' });
  const cmd = (cwd, bin, ...args) => {
    const r = spawnSync(bin, args, { cwd, env, encoding: 'utf8' });
    expect({ args, status: r.status, err: r.status ? r.stderr : '' }).toEqual({ args, status: 0, err: '' });
    return r.stdout;
  };
  const registry = path.join(tools, 'pr-registry.mjs');
  expect(cmd(project, 'bun', registry, 'status')).toContain('No sessions claimed.');
  cmd(project, 'bun', registry, 'claim', '--plan', 'p', '--session', 's', '--repo', project, '--worktree');
  const worktree = path.join(shared, 'project-wt/s');
  expect(cmd(worktree, 'git', 'branch', '--show-current')).toBe('p/s\n');
  expect(fs.existsSync(path.join(worktree, '.claude/skills/vivera/SKILL.md'))).toBe(true);
  put(path.join(worktree, 'src/a.mjs'), 'export const v = 1;\n');
  cmd(worktree, 'git', 'commit', '-qam', 'a');
  cmd(worktree, 'git', 'push', '-q', 'origin', 'HEAD:main');
  cmd(project, 'bun', path.join(tools, 'session-cleanup.mjs'), '--session', 's');
  expect(fs.existsSync(worktree)).toBe(false);
  expect(cmd(project, 'git', 'branch', '--list', 'p/s')).toBe('');
  expect(fs.existsSync(path.join(shared, 'vivera/pr.registry.json'))).toBe(true);
  expect(fs.existsSync(own) ? fs.readFileSync(own, 'utf8') : null).toBe(before);
  // How a round is run and scored is not for the session to read.
  expect(fs.readdirSync(tools, { recursive: true }).filter((f) => /parallel|paired|\.test\./.test(f))).toEqual([]);
}, 60_000);
