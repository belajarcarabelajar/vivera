// scripts/lib/gate-receipt.mjs
//
// Proof that a gate ran on a commit: one JSON file per commit under the git common dir, so
// every worktree of the repository reads the same receipts and none is ever committed.

import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from './atomic-write.mjs';
import { gitText } from './git.mjs';

function receiptPath(repo, sha) {
  const common = gitText(repo, ['rev-parse', '--git-common-dir']).trim();
  return path.join(path.resolve(repo, common), 'vivera-gate', `${sha}.json`);
}

export function writeReceipt(repo, { sha, base, code, dirty, waived, source }) {
  const file = receiptPath(repo, sha);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeFileAtomic(file, `${JSON.stringify({ sha, base, code, dirty, waived, source, at: new Date().toISOString() }, null, 2)}\n`);
}

/** The receipt of a commit, or null when there is none or it is not readable JSON. */
export function readReceipt(repo, sha) {
  try {
    return JSON.parse(fs.readFileSync(receiptPath(repo, sha), 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT' || e instanceof SyntaxError) return null;
    throw e;
  }
}

/** Null when the receipt proves a green gate on the commit itself, else the reason it does not. */
export function receiptProblem(receipt) {
  if (!receipt) return 'no gate receipt for this commit';
  if (receipt.code !== 0) return `the last gate on this commit exited ${receipt.code}`;
  if (receipt.dirty !== false) return 'the gate ran on a tree with uncommitted changes, not on this commit';
  return null;
}

const treeState = (repo) => ({
  sha: gitText(repo, ['rev-parse', 'HEAD']).trim(),
  status: gitText(repo, ['status', '--porcelain']),
});

/** Runs a local gate and records it. The tree is read before and after, because an edit or a
 * commit made while the suites run means they did not all test the recorded commit. */
export function recordGate(repo, base, run, warn) {
  let before;
  try {
    before = treeState(repo);
  } catch { /* reported below, where the missing state stops the write */ }
  const { code, results } = run();
  try {
    const after = treeState(repo);
    if (!before) throw new Error('HEAD or git status was unreadable before the run');
    writeReceipt(repo, {
      sha: before.sha,
      base,
      code,
      dirty: Boolean(before.status || after.status) || before.sha !== after.sha,
      waived: results.filter((r) => r.status === 'WAIVED').map((r) => ({ suite: r.name, reason: r.reason })),
      source: 'local',
    });
  } catch (e) {
    warn(`warning: gate receipt not written: ${e.message}`);
  }
  return code;
}
