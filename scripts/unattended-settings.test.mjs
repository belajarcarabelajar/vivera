import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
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
    expect(sandbox.excludedCommands ?? []).toEqual([]);
  });

  test('no extra write path covers the home folder, a config folder or a folder on PATH', () => {
    const wide = /^(?:~|~\/|\/|\/home|~\/\.(?:config|claude|ssh|bashrc|local|local\/bin))\/?$/;
    for (const dir of settings().sandbox.filesystem.allowWrite) expect(dir).not.toMatch(wide);
  });

  test('the actions that always wait for a human are denied', () => {
    const { deny } = settings().permissions;
    for (const rule of [
      'Bash(gh pr merge *)',
      'Bash(git push --force *)',
      'Bash(git push * --force *)',
      'Bash(git push -f *)',
      'Bash(git push --force-with-lease *)',
      'Bash(git reset --hard *)',
      'Bash(git branch -D *)',
    ]) expect(deny).toContain(rule);
  });

  test('the entry gate names the template and says what it does not cover', () => {
    const skill = read('skills/vivera-overnight/SKILL.md');
    expect(skill).toContain('--settings');
    expect(skill).toContain(TEMPLATE);
    expect(skill).toMatch(/Edit and Write tools[^.]*not/);
  });
});
