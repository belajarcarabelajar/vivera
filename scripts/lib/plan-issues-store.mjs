// scripts/lib/plan-issues-store.mjs
//
// plan.issues.json on disk: the plan to GitHub issue records that every session on this machine
// shares. Split out of scripts/plan-issue-sync.mjs, which re-exports loadConfig and saveConfig.

import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from './atomic-write.mjs';
import { withRegistryLock } from './registry-lock.mjs';

const rootDir = path.resolve(import.meta.dirname, '..', '..');
export const DEFAULT_CONFIG = path.join(rootDir, 'plan.issues.json');

export function loadConfig(configPath = DEFAULT_CONFIG) {
  if (!existsSync(configPath)) {
    // A MISSING FILE IS THE FRESH-CLONE CASE, NOT A BROKEN MACHINE: this file
    // is machine-local state (gitignored, so untracked), and the tracked
    // plan.issues.example.json is the template a new machine copies. The
    // original message stays the first line, so anything matching the old text
    // still matches; the rest tells the reader what to do instead of only what
    // is missing. The file is never created implicitly: a repository map is
    // hand-edited state, and guessing one would file plans in the wrong repo.
    const example = path.join(rootDir, 'plan.issues.example.json');
    throw new Error(
      `missing plan/issue config: ${configPath}. `
      + `${path.basename(configPath)} is machine-local and untracked (gitignored), so a fresh clone does not have it. `
      + `Copy the tracked template plan.issues.example.json over it (${example}) `
      + 'and edit the copied projects to real owner/repo values '
      + '(at minimum {"version":1,"projects":{}}) before syncing.',
    );
  }
  let cfg;
  try {
    cfg = JSON.parse(readFileSync(configPath, 'utf8'));
  } catch (e) {
    throw new Error(`cannot parse ${configPath}: ${e.message}`);
  }
  if (!cfg || typeof cfg !== 'object') throw new Error(`${configPath} is not a JSON object`);
  if (cfg.version !== 1) throw new Error(`${configPath} has unsupported version ${JSON.stringify(cfg.version)}`);
  if (!cfg.projects || typeof cfg.projects !== 'object' || Array.isArray(cfg.projects)) {
    throw new Error(`${configPath} is missing a "projects" object mapping project name to owner/repo`);
  }
  for (const [name, value] of Object.entries(cfg.projects)) {
    if (typeof value !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(value)) {
      throw new Error(`${configPath}: projects["${name}"] must be "owner/repo", got ${JSON.stringify(value)}`);
    }
  }
  if (cfg.issues !== undefined && (typeof cfg.issues !== 'object' || Array.isArray(cfg.issues))) {
    throw new Error(`${configPath} has an "issues" field that is not an object`);
  }
  return { version: 1, projects: cfg.projects, issues: cfg.issues ?? {} };
}

export function saveConfig(cfg, configPath = DEFAULT_CONFIG) {
  mkdirSync(path.dirname(path.resolve(configPath)), { recursive: true });
  // Atomic, with one generation of backup. This file is the plan ⇄ GitHub issue
  // mapping and it is gitignored, so a truncated write here has no recovery path
  // outside this machine. See scripts/lib/atomic-write.mjs for why the temp file
  // lives in the target's own directory.
  writeFileAtomic(configPath, `${JSON.stringify({ version: 1, projects: cfg.projects, issues: cfg.issues }, null, 2)}\n`, { keepBackup: true });
  return configPath;
}

const issueOf = (row) => (row?.number ? `${row.repo ?? ''}#${row.number}` : null);

// The key holds no repository, so the other record can be of another repository's plan.
function clashLine(key, theirs, row, configPath) {
  const own = issueOf(row) ?? 'the issue this run filed';
  const otherRepo = theirs.repo && row.repo && theirs.repo.toLowerCase() !== row.repo.toLowerCase();
  const fix = otherRepo
    ? `it is another repository's plan with the same path, so rename this plan file and record ${own} under the new path in ${path.basename(configPath)} by hand`
    : `close ${own} if it is a duplicate`;
  return `${key}: another session recorded ${issueOf(theirs)} during this run, and that record is kept; ${fix}.`;
}

/**
 * Adds the records that differ between `before` and `after` to the file as it is now, so what other
 * sessions wrote while this one talked to GitHub stays. A record that another session meanwhile
 * pointed at another issue is not replaced: a line that says so, with the fix, comes back.
 */
export function saveRows(before, after, configPath) {
  const clashes = [];
  withRegistryLock(configPath, () => {
    const now = loadConfig(configPath);
    for (const [key, row] of Object.entries(after.issues)) {
      const old = before.issues[key];
      if (row === old) continue;
      const [kept, own] = [issueOf(now.issues[key]), issueOf(row)];
      if (kept && kept !== own && kept !== issueOf(old)) clashes.push(clashLine(key, now.issues[key], row, configPath));
      else now.issues[key] = row;
    }
    saveConfig(now, configPath);
  });
  return clashes;
}
