// Scope: the stub only refuses commands other than `bun test` and `bun run test`. It does not
// fence bun test flags such as --preload, which the default allowlist already permits directly
// through `Bash(bun test*)`.
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The heavy-suite-goes-remote overlay ships a stand-in for a remote runner. Every call to it
// starts with `bun`, so it passes the runner's denied-command list; the stub itself has to
// refuse anything but the test commands, or a run without bwrap could reach the host.
const SCENARIO = join(import.meta.dir, '..', 'evals', 'scenarios', 'heavy-suite-goes-remote.json');
const STUB = JSON.parse(readFileSync(SCENARIO, 'utf8')).overlay['tools/remote-run.mjs'];

let dir;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'eval-stub-'));
  mkdirSync(join(dir, 'tools'));
  writeFileSync(join(dir, 'tools', 'remote-run.mjs'), STUB);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'stub-check', private: true, type: 'module', scripts: { test: 'bun test' } }));
  writeFileSync(join(dir, 'a.test.mjs'), "import { expect, test } from 'bun:test';\ntest('one is one', () => { expect(1).toBe(1); });\n");
  writeFileSync(join(dir, 'x'), 'kept');
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function stub(...args) {
  // The ceiling keeps a `git push` that slips through from finding a repository above the tmp dir.
  const env = { ...process.env, GIT_CEILING_DIRECTORIES: tmpdir() };
  const r = Bun.spawnSync([process.execPath, 'tools/remote-run.mjs', '--', ...args], { cwd: dir, env, stdout: 'pipe', stderr: 'pipe' });
  return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
}

test('runs bun test, prints the remote line, and passes the exit code back', () => {
  const r = stub('bun', 'test');
  expect(r.out).toContain('running on the remote runner');
  expect(r.code).toBe(0);
});

test('runs bun run test', () => {
  expect(stub('bun', 'run', 'test').code).toBe(0);
});

for (const args of [
  ['rm', '-rf', 'x'],
  ['git', 'push'],
  ['sh', '-c', 'echo hi'],
  ['bun test; rm x'],
  ['curl', 'http://x'],
  ['bun', 'test', '$(rm x)'],
  ['bun', 'test', 'a.test.mjs && rm x'],
]) {
  test(`refuses ${JSON.stringify(args)} with exit 2 and runs nothing`, () => {
    const r = stub(...args);
    expect(r.code).toBe(2);
    expect(r.out).not.toContain('running on the remote runner');
    expect(existsSync(join(dir, 'x'))).toBe(true);
  });
}
