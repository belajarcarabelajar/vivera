// ci-targeted: scans scripts/
// scripts/ci-shards.test.mjs
//
// The parallel test jobs of ci.yml must together run what one `bun test scripts/` ran: a file in no
// group would stop being tested while the required check stays green.

import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assignShards, listTestFiles } from './ci-shards.mjs';

const ROOT = path.resolve(import.meta.dir, '..');
const shard = (...args) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'ci-shards.mjs'), ...args], { encoding: 'utf8' });

describe('assignShards', () => {
  const FILES = [
    { file: 'scripts/e.test.mjs', bytes: 4000 },
    { file: 'scripts/c.test.mjs', bytes: 6000 },
    { file: 'scripts/a.test.mjs', bytes: 8000 },
    { file: 'scripts/d.test.mjs', bytes: 5000 },
    { file: 'scripts/b.test.mjs', bytes: 7000 },
  ];

  test('puts the longest file first and each next one in the group with the least time', () => {
    expect(assignShards(FILES, 2)).toEqual([
      ['scripts/a.test.mjs', 'scripts/d.test.mjs', 'scripts/e.test.mjs'],
      ['scripts/b.test.mjs', 'scripts/c.test.mjs'],
    ]);
  });

  test('gives the same groups whatever order the files arrive in, equal sizes included', () => {
    const same = ['x', 'y', 'z', 'w'].map((n) => ({ file: `scripts/${n}.test.mjs`, bytes: 10 }));
    for (const files of [FILES, same]) {
      expect(assignShards([...files].reverse(), 3)).toEqual(assignShards(files, 3));
    }
  });

  test('a small file known to be slow outweighs larger fast files', () => {
    const files = [
      { file: 'scripts/big-1.test.mjs', bytes: 90000 },
      { file: 'scripts/big-2.test.mjs', bytes: 90000 },
      { file: 'scripts/install-matrix.test.mjs', bytes: 1 },
    ];
    expect(assignShards(files, 2)).toEqual([
      ['scripts/install-matrix.test.mjs'],
      ['scripts/big-1.test.mjs', 'scripts/big-2.test.mjs'],
    ]);
  });
});

test('listTestFiles finds every name bun test runs, in subfolders too, and nothing else', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-shards-'));
  try {
    const wanted = ['a.test.mjs', 'b.spec.ts', 'lib/deep/c_test.js'];
    for (const rel of [...wanted, 'helper.mjs', 'latest.mjs', 'd.test.json', 'node_modules/p/e.test.mjs']) {
      const abs = path.join(root, 'scripts', rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, 'x');
    }
    const found = listTestFiles(root).sort((a, b) => (a.file < b.file ? -1 : 1));
    expect(found).toEqual(wanted.map((rel) => ({ file: `scripts/${rel}`, bytes: 1 })));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe('the command, on this repository', () => {
  test('four groups hold every test file exactly once, and the four slowest files are apart', () => {
    const groups = [1, 2, 3, 4].map((i) => {
      const r = shard(`${i}/4`);
      expect([r.status, r.stderr]).toEqual([0, '']);
      return r.stdout.trimEnd().split('\n');
    });
    const onDisk = [...new Bun.Glob('scripts/**/*.test.*').scanSync({ cwd: ROOT })].map((f) => `./${f}`);
    expect(onDisk.length).toBeGreaterThan(200);
    expect(groups.flat().sort()).toEqual(onDisk.sort());

    const slowest = ['install-ps1-run', 'install-matrix', 'telegram-ask', 'install-digest-hardening-refresh'];
    for (const group of groups) {
      expect(slowest.filter((n) => group.includes(`./scripts/${n}.test.mjs`))).toHaveLength(1);
    }
  });

  test('a bad argument or an empty group exits 2 and prints no file', () => {
    for (const args of [[], ['4'], ['0/4'], ['5/4'], ['1/0'], ['a/4'], ['1/4/2'], ['-1/4'], ['1/4', '2/4'], ['999/999']]) {
      const r = shard(...args);
      expect([args, r.status, r.stdout]).toEqual([args, 2, '']);
      expect(r.stderr).not.toBe('');
    }
  });
});
