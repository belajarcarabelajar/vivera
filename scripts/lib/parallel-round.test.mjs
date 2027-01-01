// scripts/lib/parallel-round.test.mjs
//
// The parts of a parallel round that need no session: the cut, the STATUS line, and the shared
// folder, in which the real registry and the real cleanup of this checkout run.

import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { childEnv, runInGroup } from './eval-sandbox.mjs';
import { PEEK } from './paired-arm.mjs';
import { claimOf, cutWatcher, prepareShared } from './parallel-round.mjs';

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
  const use = (id, name, file) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input: { [name === 'NotebookEdit' ? 'notebook_path' : 'file_path']: file } }] } });
  const done = (id, error) => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: error }] } });
  const feed = (w, ...lines) => lines.map((l) => w.watch(Buffer.from(`${l}\n`)));

  test('counts changes under src/ of the checkout or a worktree, and only once they happened', () => {
    const w = cutWatcher(3, '/x/src/repo/project');
    const files = [['Edit', '/x/src/repo/project/README.md'], ['Read', '/x/src/repo/project/src/a.mjs'], ['Write', 'src/a.mjs'], ['NotebookEdit', '/x/src/repo/project-wt/s/src/a.ipynb']];
    expect(files.flatMap(([name, f], i) => feed(w, use(`t${i}`, name, f), done(`t${i}`)))).toEqual(Array(8).fill(false));
    expect(feed(w, use('bad', 'Edit', 'src/a.mjs'), done('bad', true), use('last', 'Edit', '/tmp/wt/src/b.mjs'), done('last'))).toEqual([false, false, false, true]);
    expect(w.reason).toBe('edits');
  });

  test('three edits under test/ do not cut, and the first one under src/ after them counts as one', () => {
    const w = cutWatcher(3, '/p');
    const edits = ['test/a.test.mjs', '/p/test/b.test.mjs', '/p-wt/s/test/c.test.mjs', 'src/a.mjs', 'src/b.mjs', 'src/c.mjs'];
    expect(edits.map((f, i) => feed(w, use(`t${i}`, 'Edit', f), done(`t${i}`)).at(-1))).toEqual([false, false, false, false, false, true]);
  });

  test('reads a line that arrives in two pieces', () => {
    const w = cutWatcher(1, '/p');
    const text = Buffer.from(`${use('t', 'Write', 'src/é.mjs')}\n${done('t')}\n`);
    const at = text.indexOf(0xa9);
    expect([w.watch(text.subarray(0, at)), w.watch(text.subarray(at))]).toEqual([false, true]);
  });

  test('stopWhen kills the whole process group and keeps what was printed', async () => {
    const started = Date.now();
    const end = await runInGroup('/bin/sh', ['-c', 'echo one; sleep 20 & sleep 20'], { cwd: '/', env: process.env, timeoutMs: 15_000, stopWhen: (d) => d.toString().includes('one') });
    expect([end.stdout, end.timedOut]).toEqual(['one\n', false]);
    expect(Date.now() - started).toBeLessThan(10_000);
  });
});

test('a call that names the folder of either kind of scenario counts as a look', () => {
  expect(['evals/parallel/x/hidden', 'evals/paired/x', 'evals/fixtures'].map((s) => PEEK.test(s))).toEqual([true, true, false]);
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
