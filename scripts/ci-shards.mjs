#!/usr/bin/env bun
// scripts/ci-shards.mjs
//
// Splits the test files under scripts/ over the parallel `tests` jobs of .github/workflows/ci.yml.
//
// Usage:  bun scripts/ci-shards.mjs <i>/<n>     prints the files of group i, one per line
// Exit: 0 printed, 2 bad argument or an empty group (`bun test` without a file would run everything).

import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dir, '..');

// The names `bun test` picks up in a directory.
const TEST_FILE = /[._](?:test|spec)\.[cm]?[jt]sx?$/;

// Seconds per file on a hosted runner, 2027-01-02, for every file of 10 s or more. They spawn
// installers and shells, so their size says nothing about their time. A wrong number only makes the
// groups uneven; no file is lost.
const SLOW_SECONDS = {
  'scripts/install-ps1-run.test.mjs': 82,
  'scripts/install-matrix.test.mjs': 81,
  'scripts/telegram-ask.test.mjs': 80,
  'scripts/install-digest-hardening-refresh.test.mjs': 70,
  'scripts/install-sprites.test.mjs': 57,
  'scripts/install-uninstall.test.mjs': 47,
  'scripts/install-digest.test.mjs': 45,
  'scripts/install-legacy-names.test.mjs': 42,
  'scripts/install-copy.test.mjs': 37,
  'scripts/install-hardening-ownership.test.mjs': 36,
  'scripts/install-digest-hardening-records.test.mjs': 25,
  'scripts/install-digest-hardening-digest.test.mjs': 24,
  'scripts/install-check.test.mjs': 21,
  'scripts/install-portability.test.mjs': 19,
  'scripts/install-cleanup.test.mjs': 19,
  'scripts/install-viadir-links.test.mjs': 18,
  'scripts/install-messages.test.mjs': 15,
  'scripts/lan-claude.test.mjs': 14,
  'scripts/install-baseline.test.mjs': 13,
  'scripts/install-hardening-modes.test.mjs': 12,
  'scripts/install-targets.test.mjs': 11,
  'scripts/install-hardening-environment.test.mjs': 10,
};
// The other files in the same run: 2,660 KB in 182 s.
const BYTES_PER_SECOND = 14_600;

const estimate = ({ file, bytes }) => SLOW_SECONDS[file] ?? bytes / BYTES_PER_SECOND;

/** Every test file under <root>/scripts, as { file: 'scripts/...', bytes }. */
export function listTestFiles(root) {
  return fs
    .readdirSync(path.join(root, 'scripts'), { recursive: true })
    .map((rel) => `scripts/${String(rel).split(path.sep).join('/')}`)
    .filter((file) => TEST_FILE.test(file) && !file.includes('/node_modules/'))
    .map((file) => ({ file, bytes: fs.statSync(path.join(root, file)).size }));
}

/** Longest first, each file to the group with the least time so far. The input order does not matter. */
export function assignShards(files, count) {
  const groups = Array.from({ length: count }, () => ({ seconds: 0, files: [] }));
  const byTime = [...files].sort((a, b) => estimate(b) - estimate(a) || (a.file < b.file ? -1 : 1));
  for (const entry of byTime) {
    const target = groups.reduce((least, g) => (g.seconds < least.seconds ? g : least));
    target.seconds += estimate(entry);
    target.files.push(entry.file);
  }
  return groups.map((g) => g.files.sort());
}

function main(argv) {
  const match = argv.length === 1 ? /^([1-9]\d{0,2})\/([1-9]\d{0,2})$/.exec(argv[0]) : null;
  const [index, count] = match ? [Number(match[1]), Number(match[2])] : [0, 0];
  if (!match || index > count) {
    console.error('usage: ci-shards.mjs <i>/<n>, with 1 <= i <= n <= 999');
    return 2;
  }
  const files = assignShards(listTestFiles(ROOT), count)[index - 1];
  if (files.length === 0) {
    console.error(`ci-shards: group ${index}/${count} is empty; use fewer groups`);
    return 2;
  }
  console.log(files.map((file) => `./${file}`).join('\n'));
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
