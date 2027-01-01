// scripts/lib/registry-extra-test-helpers.mjs
//
// Shared by the pr-registry-extra tests: a temporary registry file and a fake `gh` on
// PATH that logs each call.

import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, chmodSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadRegistry } from '../pr-registry.mjs';
import { gitText } from './git.mjs';

const SCRIPT = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'pr-registry.mjs');
export const ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com',
  PLAN_ISSUES_CONFIG: path.join(tmpdir(), 'pr-registry-extra-no-issue-store', 'plan.issues.json'),
};
export const AT = '2026-10-01T00:00:00Z';
// A pull request body that `open` accepts.
export const BODY = 'body\n\n## Request check\n\n| Item | Evidence | Result |\n|---|---|---|\n| add the thing | exit 0 | done |\n\n## Open risks\n\nnone\n';
export const extra = (number, branch, rest) => ({ number, branch, state: 'open', recorded_at: AT, ...rest });

// `answers` maps a PR number to the JSON that `gh pr view` prints; `pr create` prints PR 77.
export function fixture(rows, answers = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'pr-registry-extra-'));
  const bin = path.join(dir, 'bin');
  const log = path.join(dir, 'gh.log');
  mkdirSync(bin);
  const views = Object.entries(answers).map(([n, a]) => `  "pr view ${n} "*) echo '${JSON.stringify(a)}' ;;`).join('\n');
  writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\necho "$*" >> '${log}'\nprev=\nfor a in "$@"; do [ "$prev" = --body-file ] && cp "$a" '${log}.body'; prev=$a; done\ncase "$*" in\n${views}\n  "pr create "*) echo "https://github.com/acme/widgets/pull/77" ;;\n  *) echo "gh: HTTP 502" >&2; exit 1 ;;\nesac\n`);
  chmodSync(path.join(bin, 'gh'), 0o755);
  const repo = path.join(dir, 'widgets');
  const file = path.join(dir, 'pr.registry.json');
  const sessions = rows.map((r) => ({
    plan: 'p', branch: `p/${r.session}`, worktree: `${dir}/wt/${r.session}`, repo, base: 'main', pr: null, depends_on: [], claimed_at: new Date().toISOString(), ...r,
  }));
  writeFileSync(file, `${JSON.stringify({ version: 1, sessions }, null, 2)}\n`);
  const cli = (...args) => {
    const r = Bun.spawnSync(['bun', SCRIPT, ...args, '--registry', file], { env: { ...process.env, ...ENV, PATH: `${bin}:${process.env.PATH}` } });
    return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
  };
  return {
    dir, repo, file, log, cli,
    raw: () => readFileSync(file, 'utf8'),
    session: (id = 'w1') => loadRegistry(file).sessions.find((s) => s.session === id),
    calls: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

export function using(f, body) {
  try {
    body(f);
  } finally { f.cleanup(); }
}

// dup-defs: allow a test git with a fixed identity, not the one in docs-drift
export function git(cwd, ...args) {
  return gitText(cwd, args, { env: { ...process.env, ...ENV } }).trim();
}
