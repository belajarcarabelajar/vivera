import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { STEPS, compareVerdicts, publicRemote } from './sandbox-probe.mjs';

const ROOT = path.join(import.meta.dir, '..');
const steps = [{ name: 'commit', expect: 'allowed' }, { name: 'foreign host', expect: 'refused' }];
const works = { commit: true, 'foreign host': true };
const tight = { commit: true, 'foreign host': false };

describe('verdict comparison', () => {
  test('0 when every step ends as expected', () => {
    expect(compareVerdicts(steps, works, tight).exitCode).toBe(0);
  });

  test('1 when a refused step works, naming the step, the expected and the seen verdict', () => {
    const { exitCode, lines } = compareVerdicts(steps, works, { ...tight, 'foreign host': true });
    expect(exitCode).toBe(1);
    expect(lines.filter((line) => line.startsWith('DIFFERS'))).toEqual(['DIFFERS  foreign host: expected refused, seen allowed']);
  });

  test('1 when an allowed step is refused', () => {
    const { exitCode, lines } = compareVerdicts(steps, works, { ...tight, commit: false });
    expect(exitCode).toBe(1);
    expect(lines).toContain('DIFFERS  commit: expected allowed, seen refused');
  });

  test('2 when a step fails without the settings, even when the settings run looks right', () => {
    const { exitCode, lines } = compareVerdicts(steps, { ...works, 'foreign host': false }, tight);
    expect(exitCode).toBe(2);
    expect(lines).toContain('BROKEN   foreign host: fails without the settings too');
  });

  test('2 when a step never ran in either run, even next to a mismatch', () => {
    expect(compareVerdicts(steps, { commit: true }, tight).exitCode).toBe(2);
    expect(compareVerdicts(steps, works, { commit: false }).exitCode).toBe(2);
    expect(compareVerdicts(steps, {}, {}).exitCode).toBe(2);
  });
});

describe('steps', () => {
  test('every allowed host has an allowed step that needs it', () => {
    const { allowedDomains } = JSON.parse(fs.readFileSync(path.join(ROOT, 'templates/unattended-settings.json'), 'utf8')).sandbox.network;
    const needed = STEPS.filter((step) => step.expect === 'allowed').map((step) => step.needsHost);
    for (const host of allowedDomains) expect(needed).toContain(host);
  });

  test('step names are unique, because verdicts are keyed by name', () => {
    expect(new Set(STEPS.map((step) => step.name)).size).toBe(STEPS.length);
  });
});

test('the fetch step uses an anonymous HTTPS address of the origin, or a public repository', () => {
  const fallback = 'https://github.com/git/git.git';
  expect([
    'https://github.com/owner/repo.git',
    'git@github.com:owner/repo.git',
    'ssh://git@github.com/owner/repo.git',
    'https://user:FAKE@github.com/owner/repo',
    'https://git.example.com/owner/repo.git',
    '',
  ].map(publicRemote)).toEqual([
    'https://github.com/owner/repo.git',
    'https://github.com/owner/repo.git',
    'https://github.com/owner/repo.git',
    'https://github.com/owner/repo.git',
    fallback,
    fallback,
  ]);
});

test('a missing claude command is a broken method, not a verdict', () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-path-'));
  try {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts/sandbox-probe.mjs')], { env: { PATH: empty, HOME: empty }, encoding: 'utf8' });
    expect([r.status, r.stderr.includes('claude')]).toEqual([2, true]);
  } finally { fs.rmSync(empty, { recursive: true, force: true }); }
});
