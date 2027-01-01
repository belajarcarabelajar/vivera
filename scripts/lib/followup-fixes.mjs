// scripts/lib/followup-fixes.mjs
//
// Which merged pull requests had lines changed by a fix commit of another,
// later pull request? A light form of the SZZ algorithm: take the lines a fix
// removes or rewrites, blame them just before the fix, and map each blamed
// commit to the pull request that landed it.

import { gitText } from './git.mjs';

const DAY_S = 86400;
const FIX_RE = /^(fix|hotfix|bugfix)(\([^)]*\))?!?:/i;
const NOT_CODE_RE = /(^|\/)(docs?|evidence|plans?|node_modules|dist|archive|data|\.github)\/|\.(md|mdx|txt|lock|lockb|json|jsonl|csv|svg|png|jpg|webp|snap|toml|yml|yaml)$|(^|\/)(__tests__|tests?|e2e|evals?)\/|\.(test|spec)\.[a-z]+$/i;
const isCode = (file) => !NOT_CODE_RE.test(file);
// A longer hunk is a removal or a rewrite of a whole block, which says little about a bug in it.
const MAX_HUNK = 200;
const SIZES = [['up to 100', 0, 100], ['101 to 400', 101, 400], ['above 400', 401, Infinity]];

const tabRows = (text) => text.split('\n').filter(Boolean).map((l) => l.split('\t'));
const percent = (part, all) => (all ? Math.round((part / all) * 1000) / 10 : null);

export function countFixesTrailers(repo, { since, until }, base = 'origin/main') {
  const args = ['log', '--format=%(trailers:key=Fixes,valueonly)'];
  if (since) args.push(`--since=${since} 00:00:00 +0000`);
  if (until) args.push(`--until=${until} 23:59:59 +0000`);
  return gitText(repo, [...args, base, '--']).split('\n').filter((l) => l.trim()).length;
}

// Merge commits, and squash merges by the "(#12)" GitHub adds. A rebase merge leaves no mark to find.
function landedPrs(repo, base) {
  return tabRows(gitText(repo, ['log', '--first-parent', '--reverse', '--format=%H%x09%P%x09%ct%x09%s', base, '--']))
    .map(([sha, parents, time, ...subject]) => {
      const number = subject.join(' ').match(/pull request #(\d+)|\(#(\d+)\)\s*$/);
      const [parent, second] = parents.split(' ');
      return { sha, parent, time: Number(time), pr: number ? Number(number[1] ?? number[2]) : null, isPr: Boolean(parent && (second || number)) };
    })
    .filter((l) => l.isPr);
}

// Added plus removed lines in code files, or null when the pull request changed no code file.
export function codeLines(repo, { parent, sha }) {
  const fields = gitText(repo, ['diff', '--numstat', '-z', '--no-ext-diff', parent, sha, '--']).split('\0');
  let total = null;
  for (let i = 0; i < fields.length - 1; i++) {
    const [added, removed, name] = fields[i].split('\t');
    // A rename leaves the name empty and puts the old and the new name in the next two fields.
    const file = name || fields[i += 2];
    if (isCode(file)) total = (total ?? 0) + (Number(added) || 0) + (Number(removed) || 0);
  }
  return total;
}

// Old-side line ranges per code file of a -U0 diff.
function removedRanges(diff) {
  const ranges = new Map();
  let file = null;
  let body = 0;
  for (const line of diff.split('\n')) {
    // Hunk text is skipped by count: a removed "-- a/x" line looks like a file header.
    if (body > 0) {
      if (!line.startsWith('\\')) body--;
      continue;
    }
    // Git ends a name that holds a space with a tab.
    if (line.startsWith('--- ')) file = line.startsWith('--- a/') ? line.slice(6).replace(/\t$/, '') : null;
    const m = line.match(/^@@ -(\d+)(?:,(\d+))? \+\d+(?:,(\d+))? @@/);
    if (!m) continue;
    const start = Number(m[1]);
    const removed = Number(m[2] ?? 1);
    body = removed + Number(m[3] ?? 1);
    if (!file || !isCode(file) || removed === 0 || removed > MAX_HUNK) continue;
    if (!ranges.has(file)) ranges.set(file, []);
    ranges.get(file).push(`${start},${start + removed - 1}`);
  }
  return ranges;
}

// The commits that last wrote the lines this fix removes or rewrites.
function blamedCommits(repo, fix) {
  const diff = gitText(repo, ['-c', 'core.quotePath=false', 'diff', '-U0', '-w', '--no-color', '--no-ext-diff', '--ignore-submodules=all', '--src-prefix=a/', '--dst-prefix=b/', `${fix}^`, fix, '--']);
  const commits = new Set();
  for (const [file, ranges] of removedRanges(diff)) {
    const blame = gitText(repo, ['blame', '-w', '--porcelain', ...ranges.flatMap((r) => ['-L', r]), `${fix}^`, '--', file]);
    for (const m of blame.matchAll(/^([0-9a-f]{40,64}) \d+ \d+/gm)) commits.add(m[1]);
  }
  return commits;
}

// from and to are epoch seconds, to is exclusive.
export function followupFixes({ repo, base, from, to, days }) {
  const readUntil = to + days * DAY_S;
  const landed = landedPrs(repo, base).filter((l) => l.time >= from && l.time < readUntil);
  const owner = new Map();
  const fixes = [];
  landed.forEach((l, i) => {
    for (const [sha, parents, ...subject] of tabRows(gitText(repo, ['log', '--format=%H%x09%P%x09%s', `${l.parent}..${l.sha}`, '--']))) {
      owner.set(sha, i);
      if (parents && !parents.includes(' ') && FIX_RE.test(subject.join(' '))) fixes.push({ sha, i });
    }
  });
  const code = new Map();
  landed.forEach((l, i) => {
    const lines = l.time < to ? codeLines(repo, l) : null;
    if (lines !== null) code.set(i, lines);
  });
  const pairs = [];
  for (const fix of fixes) {
    const origins = new Set([...blamedCommits(repo, fix.sha)].map((c) => owner.get(c)));
    for (const i of origins) {
      const gap = (landed[fix.i].time - landed[i]?.time) / DAY_S;
      if (!code.has(i) || i >= fix.i || gap > days) continue;
      pairs.push({ i, pr: landed[i].pr, prCommit: landed[i].sha, fixCommit: fix.sha, fixPr: landed[fix.i].pr, days: Math.round(gap * 100) / 100 });
    }
  }
  pairs.sort((a, b) => a.i - b.i || a.days - b.days);
  const hit = new Set(pairs.map((p) => p.i));
  const count = (ids) => {
    const n = ids.filter((i) => hit.has(i)).length;
    return { codePrs: ids.length, prsWithFollowupFix: n, percent: percent(n, ids.length) };
  };
  const newest = Number(gitText(repo, ['log', '-1', '--format=%ct', base, '--']));
  return {
    ...count([...code.keys()]),
    bySize: SIZES.map(([lines, min, max]) => ({ lines, ...count([...code].filter(([, n]) => n >= min && n <= max).map(([i]) => i)) })),
    windowComplete: readUntil <= newest,
    pairs: pairs.map(({ i, ...p }) => p),
  };
}
