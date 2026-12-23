// The stub stands in for ma-run, so no test reaches the real one: it logs its arguments
// one per line and exits with the code the test asks for.
import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readReceipt } from './lib/gate-receipt.mjs';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), 'gate-cloud.mjs');
const dirs = [];
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

function setup(code, copyRules = 0) {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-cloud-'));
  dirs.push(top);
  const dir = path.join(top, 'repo');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  const git = (...args) => spawnSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { env, encoding: 'utf8' }).stdout.trim();
  git('init', '-q', dir);
  git('-C', dir, 'commit', '-q', '--allow-empty', '-m', 'init');
  const sha = git('-C', dir, 'rev-parse', 'HEAD');
  fs.mkdirSync(path.join(dir, 'scripts'));
  fs.writeFileSync(path.join(dir, 'scripts/check-copy-rules.mjs'), `process.exit(${copyRules});\n`);
  fs.writeFileSync(path.join(dir, 'scripts/check-secrets.mjs'), '');
  const log = path.join(top, 'args.log');
  const stub = path.join(top, 'ma-run-stub.sh');
  fs.writeFileSync(stub, '#!/bin/sh\nfor a in "$@"; do echo "$a" >> "' + log + '"; done\necho streamed\nexit ' + code + '\n', { mode: 0o755 });
  const run = (args = [], bin = stub) => spawnSync(process.execPath, [CLI, ...args], { cwd: dir, env: { ...env, GATE_CLOUD_MA_RUN: bin }, encoding: 'utf8' });
  return { run, sha, dir, receipt: () => readReceipt(dir, sha), args: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : null) };
}

describe('gate-cloud', () => {
  test('sends the gate with the full flag set, streams its output, and records a green receipt', () => {
    const c = setup(0);
    const r = c.run();
    expect([r.status, r.stdout.includes('streamed')]).toEqual([0, true]);
    expect(c.args()).toEqual(['--base', 'origin/main', '--tools', 'tgrep,gh,chromium', '--', 'bun', 'run', 'ci:targeted', '--base', 'origin/main']);
    expect(c.receipt()).toMatchObject({ sha: c.sha, base: 'origin/main', code: 0, dirty: false, waived: [], source: 'cloud' });
  });

  test('the base and the waiver reach the gate, the waiver as one argument, and the receipt', () => {
    const c = setup(0);
    expect(c.run(['--base', 'origin/dev', '--waive-eval', 'no baseline in the container']).status).toBe(0);
    expect(c.args()).toEqual(['--base', 'origin/dev', '--tools', 'tgrep,gh,chromium', '--', 'bun', 'run', 'ci:targeted', '--base', 'origin/dev', '--waive-eval', 'no baseline in the container']);
    expect(c.receipt()).toMatchObject({ base: 'origin/dev', waived: [{ suite: 'eval', reason: 'no baseline in the container' }] });
  });

  test('a commit message the container never saw is checked here, and turns a green gate red', () => {
    const c = setup(0, 1);
    expect([c.run().status, c.receipt().code]).toEqual([1, 1]);
  });

  test('a red gate exits 1 and records a red receipt', () => {
    const c = setup(1);
    expect([c.run().status, c.receipt().code]).toEqual([1, 1]);
  });

  for (const code of [2, 3, 70, 143]) {
    test('ma-run exit ' + code + ' is passed on, records nothing, and says there is no verdict', () => {
      const c = setup(code);
      const r = c.run();
      expect([r.status, c.receipt(), r.stderr.includes('no verdict')]).toEqual([code, null, true]);
    });
  }

  test('without ma-run it exits 2 and names the local gate', () => {
    const c = setup(0);
    const r = c.run([], '/nonexistent/ma-run');
    expect([r.status, r.stderr.includes('bun run ci:targeted'), c.receipt()]).toEqual([2, true, null]);
  });

  test('an unknown flag, a gate-only flag, or an empty waiver exits 2 before ma-run starts', () => {
    const c = setup(0);
    for (const args of [['--nope'], ['--plan'], ['--full'], ['--waive-eval', ' ']]) {
      const r = c.run(args);
      expect([args[0], r.status, r.stderr.includes('usage: gate-cloud.mjs')]).toEqual([args[0], 2, true]);
    }
    expect(c.args()).toBeNull();
  });
});
