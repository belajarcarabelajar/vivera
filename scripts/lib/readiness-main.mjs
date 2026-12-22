// scripts/lib/readiness-main.mjs
//
// Where plan-closeout.mjs --readiness reads a plan's skip_if when no --cwd is
// given. By default it is the checkout that holds the plan. Once every registry
// session of the plan is merged or closed, that checkout often carries the
// plan's own closing commit, so it is ahead of origin/main and a skip_if asking
// whether HEAD reached origin/main fails there although the work landed. A task
// OPEN there is then read again in a temporary detached worktree at origin/main
// of the same repository; only a pass there changes its row. Offline: origin/main
// is read as it is, never fetched.
//
// A skip_if written during the work often starts with `cd <session worktree>`.
// The worktree is removed after the merge, so that probe failed forever and the
// plan never read READY (4 vivera plans on 2026-12-23). landedPaths names those
// worktrees, and the probe then runs in the repository of the merged session.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { missingTestPaths } from './test-paths.mjs';

export function defaultCwd(planFile) {
  const dir = path.dirname(planFile);
  if (dir.endsWith(path.join('docs', 'code-plan', 'plans'))) return path.resolve(dir, '..', '..', '..');
  return process.cwd();
}

const gitExit = (cwd, ...args) => spawnSync('git', ['-C', cwd, ...args], { stdio: 'ignore' }).status;

// The same rule as auditCloseout: at least one session merged and none unfinished.
export function planLanded(sessions, planId) {
  const own = sessions.filter((s) => s.plan === planId);
  return own.some((s) => s.state === 'merged') && own.every((s) => s.state === 'merged' || s.state === 'closed');
}

// Pairs [gone worktree, repository] of the plan's merged sessions. An unfinished session's gone worktree is
// left alone: its work may exist nowhere else.
export function landedPaths(sessions = [], planId) {
  return sessions
    .filter((s) => s.plan === planId && s.state === 'merged' && s.worktree && s.repo && !existsSync(s.worktree) && existsSync(s.repo))
    .map((s) => [s.worktree, s.repo]);
}

// Replaces a path only where it ends, so /wt/demo never rewrites /wt/demo-two.
export function redirectPaths(cmd, pairs) {
  let out = cmd;
  for (const [from, to] of pairs) {
    out = out.split(from).reduce((a, rest) => a + (/^[\w.-]/.test(rest) ? from : to) + rest);
  }
  return out;
}

export function rereadAtMain(rows, { sessions = [], planId, cwd, run, timeoutMs, log = console.log }) {
  if (!rows.some((t) => t.state === 'OPEN') || !planLanded(sessions, planId)) return rows;
  // Exit 1 is "not an ancestor"; 128 (no repository, no origin/main) keeps today's rows.
  if (gitExit(cwd, 'merge-base', '--is-ancestor', 'HEAD', 'origin/main') !== 1) return rows;
  const dir = mkdtempSync(path.join(tmpdir(), 'readiness-main-'));
  try {
    if (gitExit(cwd, 'worktree', 'add', '--detach', '--quiet', dir, 'origin/main') !== 0) return rows;
    log(`readiness origin/main: ${dir} (every session of ${planId} is merged or closed and ${cwd} is ahead of origin/main)`);
    return rows.map((t) => {
      // bun test exits 0 when a named file is missing, so a missing file keeps the row OPEN here too.
      if (t.state !== 'OPEN' || missingTestPaths(t.skipIf, dir).length) return t;
      const r = run(t.skipIf, { cwd: dir, timeoutMs });
      return !r.timedOut && r.exit === 0 ? { id: t.id, state: 'DONE', skipIf: t.skipIf } : t;
    });
  } finally {
    // remove --force drops this worktree's metadata; a repo-wide prune would also drop
    // other unlocked worktrees whose folders are missing, so it runs only when remove failed.
    const removed = gitExit(cwd, 'worktree', 'remove', '--force', dir) === 0;
    rmSync(dir, { recursive: true, force: true });
    if (!removed) gitExit(cwd, 'worktree', 'prune');
  }
}
