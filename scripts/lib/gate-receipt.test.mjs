import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readReceipt, receiptProblem, writeReceipt } from './gate-receipt.mjs';

const SHA = 'a'.repeat(40);
const GREEN = { sha: SHA, base: 'origin/main', code: 0, dirty: false, waived: [{ suite: 'eval', reason: 'why' }], source: 'local' };
const dirs = [];
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

function repo() {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-receipt-'));
  dirs.push(top);
  const dir = path.join(top, 'main');
  const git = (...args) => {
    const r = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(r.stderr);
  };
  git('init', '-q', dir);
  git('-C', dir, 'commit', '-q', '--allow-empty', '-m', 'init');
  git('-C', dir, 'worktree', 'add', '-q', '--detach', path.join(top, 'wt'));
  return { dir, worktree: path.join(top, 'wt') };
}

test('a receipt written in a worktree is read from the main checkout, with a timestamp', () => {
  const { dir, worktree } = repo();
  writeReceipt(worktree, GREEN);
  expect(fs.existsSync(path.join(dir, '.git', 'vivera-gate', SHA + '.json'))).toBe(true);
  const read = readReceipt(dir, SHA);
  expect(read).toMatchObject(GREEN);
  expect(Math.abs(Date.now() - Date.parse(read.at))).toBeLessThan(60_000);
});

test('a later receipt for the same commit replaces the earlier one', () => {
  const { dir } = repo();
  writeReceipt(dir, GREEN);
  writeReceipt(dir, { ...GREEN, code: 1, source: 'cloud' });
  expect(readReceipt(dir, SHA)).toMatchObject({ code: 1, source: 'cloud' });
});

test('a missing or half-readable receipt reads as null', () => {
  const { dir } = repo();
  expect(readReceipt(dir, SHA)).toBeNull();
  writeReceipt(dir, GREEN);
  fs.writeFileSync(path.join(dir, '.git', 'vivera-gate', SHA + '.json'), '{ "code": 0');
  expect(readReceipt(dir, SHA)).toBeNull();
});

test('receiptProblem accepts only a clean run that exited 0', () => {
  expect(receiptProblem(GREEN)).toBeNull();
  expect(receiptProblem(null)).toContain('no gate receipt');
  expect(receiptProblem({ ...GREEN, code: 1 })).toContain('exited 1');
  expect(receiptProblem({ ...GREEN, code: undefined })).toContain('exited undefined');
  expect(receiptProblem({ ...GREEN, dirty: true })).toContain('uncommitted changes');
  expect(receiptProblem({ ...GREEN, dirty: undefined })).toContain('uncommitted changes');
});
