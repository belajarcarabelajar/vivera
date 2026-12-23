#!/usr/bin/env bun
// scripts/followup-fixes.mjs
//
// Read-only report: of the pull requests merged to the base in a window (whole
// UTC days) that changed code, how many had lines changed by a fix commit of
// another, later pull request within N days. scripts/lib/followup-fixes.mjs
// holds the method and its limits.
//
//   bun scripts/followup-fixes.mjs [--repo <path>] --since YYYY-MM-DD
//     --until YYYY-MM-DD [--days 14] [--base origin/main] [--json]
//
// Exit 0 ok, 1 when git fails, 2 on a usage error.

import path from 'node:path';
import { parseArgs } from 'node:util';
import { GitError, gitText } from './lib/git.mjs';
import { countFixesTrailers, followupFixes } from './lib/followup-fixes.mjs';
import { isDay, windowBounds } from './session-metrics.mjs';

const HEURISTIC = 'a heuristic: it includes planned follow-up work and misses fixes that only add lines';

function usage(msg) {
  process.stderr.write(`followup-fixes: ${msg}\nusage: bun scripts/followup-fixes.mjs [--repo <path>] --since YYYY-MM-DD --until YYYY-MM-DD [--days 14] [--base origin/main] [--json]\n`);
  return 2;
}

const pct = (v) => (v === null ? 'n/a' : `${v}%`);

function renderFollowup(r) {
  const rows = [
    ['window (UTC)', `${r.window.since} .. ${r.window.until}`],
    ['base', r.base],
    ['code PRs merged', r.codePrs],
    [`with a follow-up fix within ${r.days} days`, `${r.prsWithFollowupFix} (${pct(r.percent)})`],
    ...r.bySize.map((s) => [`  ${s.lines} changed code lines`, `${s.prsWithFollowupFix} of ${s.codePrs} (${pct(s.percent)})`]),
    ['Fixes: trailers', r.fixesTrailers],
  ];
  const width = Math.max(...rows.map(([k]) => k.length));
  return [...rows.map(([k, v]) => `${k.padEnd(width)}  ${v}`), '', ...r.notes.map((n) => `note: ${n}`)].join('\n') + '\n';
}

export function main(argv) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      strict: true,
      options: {
        repo: { type: 'string', default: '.' }, since: { type: 'string' }, until: { type: 'string' },
        days: { type: 'string', default: '14' }, base: { type: 'string', default: 'origin/main' }, json: { type: 'boolean' },
      },
    }));
  } catch (e) {
    return usage(e.message);
  }
  const { since, until, base } = values;
  for (const k of ['since', 'until']) if (!isDay(values[k])) return usage(`--${k} must be YYYY-MM-DD`);
  if (since > until) return usage('--since is after --until');
  if (!/^[1-9]\d{0,3}$/.test(values.days)) return usage('--days must be a whole number from 1 to 9999');
  // Git would read a leading dash as an option.
  if (!base || base.startsWith('-')) return usage('--base must be a ref');
  const days = Number(values.days);
  const window = { since, until };
  const { from, to } = windowBounds(window);
  try {
    // Blame paths are relative to the current directory, so every call runs at the top level.
    const repo = gitText(path.resolve(values.repo), ['rev-parse', '--show-toplevel']).replace(/\n$/, '');
    const sha = gitText(repo, ['rev-parse', '--verify', '--end-of-options', `${base}^{commit}`]).trim();
    const { windowComplete, pairs, ...counts } = followupFixes({ repo, base: sha, from: from / 1000, to: to / 1000, days });
    const notes = [HEURISTIC];
    if (!windowComplete) notes.push(`the last PRs have an incomplete follow-up window: ${days} days after ${until} is later than the newest commit on ${base}`);
    const report = { window, days, base, ...counts, fixesTrailers: countFixesTrailers(repo, window, sha), windowComplete, pairs, notes };
    process.stdout.write(values.json ? `${JSON.stringify(report, null, 2)}\n` : renderFollowup(report));
    return 0;
  } catch (e) {
    if (!(e instanceof GitError)) throw e;
    process.stderr.write(`followup-fixes: ${e.message}\n`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
