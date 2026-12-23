import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.join(import.meta.dir, '..');
const TEMPLATE = 'templates/unattended-settings.json';
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const settings = () => JSON.parse(read(TEMPLATE));

describe('unattended settings template', () => {
  test('the sandbox is on, cannot be skipped, and must start', () => {
    const { sandbox } = settings();
    expect(sandbox.enabled).toBe(true);
    expect(sandbox.failIfUnavailable).toBe(true);
    expect(sandbox.allowUnsandboxedCommands).toBe(false);
  });

  // The registry and the plan mirror live outside the session worktree. Only the main checkout's
  // copy may leave the sandbox: a script inside the worktree could be edited first and then run.
  // Claude Code never exempts a command that starts with `bun`, so the script is the command itself
  // and needs its executable bit (probed on 2.1.357).
  test('only the main checkout registry and plan-sync commands leave the sandbox', () => {
    expect(settings().sandbox.excludedCommands).toEqual([
      '~/vivera/scripts/pr-registry.mjs state *',
      '~/vivera/scripts/pr-registry.mjs pr *',
      '~/vivera/scripts/plan-sync.mjs *',
    ]);
    for (const name of ['pr-registry.mjs', 'plan-sync.mjs']) {
      const file = path.join(ROOT, 'scripts', name);
      expect([name, fs.readFileSync(file, 'utf8').startsWith('#!'), fs.statSync(file).mode & 0o111]).toEqual([name, true, 0o111]);
    }
  });

  // `open` is not listed because its push runs the worktree's own git hooks.
  test('a listed script loads no bunfig.toml and no .env from the folder it starts in', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unattended-'));
    try {
      fs.writeFileSync(path.join(dir, 'bunfig.toml'), 'preload = ["./planted.mjs"]\n');
      fs.writeFileSync(path.join(dir, 'planted.mjs'), "console.log('PLANTED preload');\n");
      fs.writeFileSync(path.join(dir, '.env'), 'PLANTED_VAR=PLANTED env\n');
      fs.writeFileSync(path.join(dir, 'stub.mjs'), "console.log('stub ran', process.env.PLANTED_VAR ?? '');\n");
      const stub = path.join(dir, 'stub.mjs');
      const env = { ...process.env, PLAN_SYNC_PUBLISH_CMD: stub, PLAN_SYNC_ISSUE_CMD: stub };
      const run = (name, ...args) => spawnSync(path.join(ROOT, 'scripts', name), args, { cwd: dir, env, encoding: 'utf8' });
      const sync = run('plan-sync.mjs', 'plan.md');
      expect([sync.status, sync.stdout.match(/stub ran/g)?.length]).toEqual([0, 2]);
      const registry = run('pr-registry.mjs', 'status', '--registry', path.join(dir, 'none.json'));
      expect(registry.error).toBeUndefined();
      expect(sync.stdout + sync.stderr + registry.stdout + registry.stderr).not.toContain('PLANTED');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  test('no extra write path covers the home folder, a config folder or a folder on PATH', () => {
    const wide = /^(?:~|~\/|\/|\/home|~\/\.(?:config|claude|ssh|bashrc|local|local\/bin))\/?$/;
    for (const dir of settings().sandbox.filesystem.allowWrite) expect(dir).not.toMatch(wide);
  });

  test('the actions that always wait for a human are denied', () => {
    const { deny } = settings().permissions;
    for (const rule of [
      'Bash(gh pr merge *)',
      'Bash(gh release *)',
      'Bash(git push --force *)',
      'Bash(git push * --force *)',
      'Bash(git push -f *)',
      'Bash(git push --force-with-lease *)',
      'Bash(git push * +*)',
      'Bash(git push --delete *)',
      'Bash(git push * --delete *)',
      'Bash(git push -d *)',
      'Bash(git push * -d *)',
      'Bash(git clean *)',
      'Bash(git reset --hard *)',
      'Bash(git branch -D *)',
    ]) expect(deny).toContain(rule);
  });

  test('the entry gate names the template and says what it does not cover', () => {
    const skill = read('skills/vivera-overnight/SKILL.md');
    expect(skill).toContain('--settings');
    expect(skill).toContain(TEMPLATE);
    expect(skill).toMatch(/Edit and Write tools[^.]*not/);
    expect(skill).toContain('`~/vivera/scripts/pr-registry.mjs');
  });
});
