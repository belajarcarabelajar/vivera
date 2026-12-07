// Commit messages under check-copy-rules.mjs --diff: an empty message must not shift
// the next commit's message out of the check. Split from check-copy-rules.test.mjs to
// keep both files under the size gate.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'check-copy-rules.mjs');
const DASH = String.fromCharCode(0x2014);

function git(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
}

const dirs = [];
after(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

test('--diff still checks a commit message that sits below an empty-message commit', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'copy-rules-msg-'));
  dirs.push(dir);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'Fixture');
  git(dir, 'config', 'user.email', 'fixture@example.invalid');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'base\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'base');
  git(dir, 'checkout', '-q', '-b', 'feature');
  git(dir, 'commit', '-q', '--allow-empty', '-m', `feat: one${DASH} two`);
  const first = git(dir, 'rev-parse', 'HEAD');
  git(dir, 'commit', '-q', '--allow-empty', '--allow-empty-message', '-m', '');
  const r = spawnSync(process.execPath, [SCRIPT, '--diff', 'main'], { cwd: dir, encoding: 'utf8' });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.ok(r.stderr.includes(`commit ${first.slice(0, 8)}`), r.stderr);
});
