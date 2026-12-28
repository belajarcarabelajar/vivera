import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { unattendedSettings } from './unattended-settings.mjs';

const ROOT = path.join(import.meta.dir, '..');
const TEMPLATE = 'templates/unattended-settings.json';
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const settings = () => JSON.parse(read(TEMPLATE));
const GENERATOR = path.join(ROOT, 'scripts/unattended-settings.mjs');
const generate = (env) => spawnSync(process.execPath, [GENERATOR], { env, encoding: 'utf8' });

describe('unattended settings template', () => {
  test('the sandbox is on, cannot be skipped, and must start', () => {
    const { sandbox } = settings();
    expect(sandbox.enabled).toBe(true);
    expect(sandbox.failIfUnavailable).toBe(true);
    expect(sandbox.allowUnsandboxedCommands).toBe(false);
  });

  // The registry lives outside the session worktree. Only the main checkout's copy may leave the
  // sandbox: a script inside the worktree could be edited first and then run. Claude Code never
  // exempts a command that starts with `bun`, so the script is the command itself and needs its
  // executable bit (probed on 2.1.357). A command that publishes is not listed: outside the sandbox
  // it would have the owner's credentials and an open network.
  test('only the main checkout registry state command leaves the sandbox', () => {
    expect(settings().sandbox.excludedCommands).toEqual(['~/vivera/scripts/pr-registry.mjs state *']);
    for (const name of ['pr-registry.mjs', 'plan-sync.mjs', 'unattended-settings.mjs']) {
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
      const generator = run('unattended-settings.mjs');
      expect(generator.status).toBe(0);
      expect([sync, registry, generator].map((r) => r.stdout + r.stderr).join('')).not.toContain('PLANTED');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  test('commands reach only the two hosts a run needs', () => {
    expect(settings().sandbox.network).toEqual({ strictAllowlist: true, allowedDomains: ['github.com', 'registry.npmjs.org'] });
  });

  test('tool credentials that the built-in list leaves readable are hidden', () => {
    expect(settings().sandbox.credentials.files).toEqual(
      ['~/.config/gh', '~/.netrc', '~/.npmrc', '~/.docker/config.json', '~/.git-credentials'].map((file) => ({ path: file, mode: 'deny' })),
    );
  });

  test('the file tools cannot write outside the working directories', () => {
    expect(settings().permissions.blockWritesOutsideWorkingDirectories).toBe(true);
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
      'Edit(~/.claude/projects/**)',
    ]) expect(deny).toContain(rule);
  });

  test('the skill launches with the generated settings, ends a sandboxed run at a commit, and names what stays open', () => {
    const skill = read('skills/vivera-overnight/SKILL.md');
    for (const text of [
      'S=$(~/vivera/scripts/unattended-settings.mjs) && claude --settings "$S"',
      TEMPLATE,
      '`~/vivera/scripts/pr-registry.mjs state',
      'ends at a committed branch plus the handoff',
      'BUN_INSTALL_CACHE_DIR',
      'VIVERA_HIDE_PATHS',
      'bun run sandbox:probe',
      'web tools, MCP servers, hooks',
    ]) expect({ text, found: skill.includes(text) }).toEqual({ text, found: true });
    expect(skill).not.toMatch(/Edit and Write tools[^.]*not/);
    expect(skill).not.toMatch(/push and `gh pr create` stay inside/);
    expect(skill).not.toContain('pr-registry.mjs state|pr');
  });
});

describe('unattended settings generator', () => {
  const HOME = '/home/user';
  const names = (env) => unattendedSettings(settings(), env).sandbox.credentials.envVars;

  test('every variable whose name looks like a secret is denied by name, once and sorted', () => {
    const env = Object.fromEntries(
      ['Z_TOKEN', 'my_secret', 'DB_PASSWORD', 'DB_PASSWD', 'APP_CREDENTIALS', 'X_API_KEY', 'XAPIKEY', 'SSH_PRIVATE_KEY', 'AWS_ACCESS_KEY_ID', 'DATABASE_URL', 'SENTRY_DSN', 'PATH', 'EDITOR', 'KEYBOARD']
        .map((name) => [name, 'v']),
    );
    expect(names(env)).toEqual(
      ['APP_CREDENTIALS', 'AWS_ACCESS_KEY_ID', 'DATABASE_URL', 'DB_PASSWD', 'DB_PASSWORD', 'SENTRY_DSN', 'SSH_PRIVATE_KEY', 'XAPIKEY', 'X_API_KEY', 'Z_TOKEN', 'my_secret']
        .map((name) => ({ name, mode: 'deny' })),
    );
  });

  test('a name Claude Code would reject is left out, so it cannot void the other entries', () => {
    expect(names({ 'BASH_FUNC_get_token%%': '() { :; }', A_TOKEN: 'v' })).toEqual([{ name: 'A_TOKEN', mode: 'deny' }]);
  });

  test('the rest of the template is unchanged and the input is not modified', () => {
    const template = settings();
    const { envVars, ...credentials } = unattendedSettings(template, { A_TOKEN: 'v' }).sandbox.credentials;
    expect(envVars).toHaveLength(1);
    expect(credentials).toEqual(template.sandbox.credentials);
    expect(template).toEqual(settings());
  });

  test('VIVERA_HIDE_PATHS adds a deny entry for each path', () => {
    const { files } = unattendedSettings(settings(), { VIVERA_HIDE_PATHS: '~/keys:/srv/secret.env:' }).sandbox.credentials;
    expect(files.slice(settings().sandbox.credentials.files.length)).toEqual([
      { path: '~/keys', mode: 'deny' },
      { path: '/srv/secret.env', mode: 'deny' },
    ]);
  });

  test('the Read tool is denied on every hidden path and on everything below it', () => {
    const { deny } = unattendedSettings(settings(), { VIVERA_HIDE_PATHS: '~/keys:/srv/secret.env' }).permissions;
    expect(deny.slice(0, settings().permissions.deny.length)).toEqual(settings().permissions.deny);
    // A path from the root needs a second slash in a permission rule; one slash means the settings folder.
    for (const rule of ['~/.config/gh', '~/keys', '//srv/secret.env']) {
      expect(deny).toContain(`Read(${rule})`);
      expect(deny).toContain(`Read(${rule}/**)`);
    }
  });

  test('the command prints one JSON object with names and no value', () => {
    const r = generate({ HOME, PATH: process.env.PATH, PROBE_API_TOKEN: 'FAKE-value-in-env' });
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout).sandbox.credentials.envVars).toEqual([{ name: 'PROBE_API_TOKEN', mode: 'deny' }]);
    expect(r.stdout + r.stderr).not.toContain('FAKE-value-in-env');
  });

  test('a relative path in VIVERA_HIDE_PATHS is a usage error that prints no settings', () => {
    for (const bad of ['keys', './keys', '~/ok:keys', '~other/keys']) {
      const r = generate({ HOME, PATH: process.env.PATH, VIVERA_HIDE_PATHS: bad });
      expect([bad, r.status, r.stdout]).toEqual([bad, 2, '']);
      expect(r.stderr).toContain('VIVERA_HIDE_PATHS');
    }
  });
});
