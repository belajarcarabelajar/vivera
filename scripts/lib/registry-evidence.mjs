// scripts/lib/registry-evidence.mjs
//
// What a session must show before the registry moves it: a green gate receipt for
// `verified`, and a review (or a stated reason for none) for `open`. Both used to
// rest on the agent's word: five pull requests were merged with a red gate, and
// none recorded who reviewed it (audit 2026-12-24).

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readReceipt, receiptProblem } from './gate-receipt.mjs';
import { refusalLines, tickCheck } from './registry-step-ticks.mjs';

export const SOFT_LINE_LIMIT = 400;
const NOT_CODE = /(?:^|\/)(?:docs?|evidence|node_modules|dist|__tests__|tests?|e2e|evals?)\/|\.(?:test|spec)\.[a-z]+$|\.(?:md|mdx|txt|lock|lockb|json|jsonl|csv|svg|png|jpg|webp|snap)$/i;

function git(cwd, ...args) {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', maxBuffer: 1 << 28 });
  return r.status === 0 ? r.stdout.trim() : null;
}

const text = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');

// null when the session may become `verified`, else the lines to print. Only a
// repository whose gate writes receipts is held to one; another repository has
// its own gate, and refusing it here would block every session it runs.
export function gateRefusal(session, { waiver } = {}) {
  if (!existsSync(path.join(session.worktree, 'scripts/lib/gate-receipt.mjs'))) return null;
  if (text(waiver)) return null;
  const head = git(session.worktree, 'rev-parse', 'HEAD');
  const receipt = head && readReceipt(session.worktree, head);
  let problem = head ? receiptProblem(receipt) : `cannot read the head commit of ${session.worktree}`;
  // A gate against HEAD or a side branch tests less than the pull request changes.
  const base = `origin/${session.base}`;
  if (!problem && receipt.base !== base) problem = `the gate compared with ${receipt.base}, not ${base}`;
  if (!problem) return null;
  return [
    `session "${session.session}" has no green gate for ${head ? head.slice(0, 12) : 'its head'}: ${problem}`,
    'Commit, then run in the worktree: bun run gate:cloud (pushed branch) or bun run ci:targeted.',
    `If the gate cannot run: state ${session.session} verified --gate-waiver "<reason>" (recorded in the slot).`,
  ];
}

// Everything `verified` asks for, in the order a session does it.
export function verifiedRefusal(session, flags) {
  if (!flags['no-step-ticks']) {
    const ticks = tickCheck(session);
    if (!ticks.ticked) return refusalLines(session, ticks);
  }
  return gateRefusal(session, { waiver: flags['gate-waiver'] });
}

// The review line for the pull request body, or an error that says what to pass.
export function reviewEvidence({ review, selfReview, cwd, branch }) {
  const how = 'open needs --review correct@<sha> (an independent reviewer\'s verdict) or --self-review "<reason>"';
  if (review && selfReview) return { error: 'pass --review or --self-review, not both' };
  if (text(selfReview)) return { line: `No independent review: ${text(selfReview)}` };
  if (!review) return { error: how };
  const m = /^(correct|not-correct)@([0-9a-f]{7,40})$/.exec(review);
  if (!m) return { error: `${how}; got ${JSON.stringify(review)}` };
  if (m[1] === 'not-correct') return { error: 'the review verdict is not-correct; fix the blocking findings and review again before opening' };
  const sha = git(cwd, 'rev-parse', '--verify', '--quiet', `${m[2]}^{commit}`);
  if (!sha || git(cwd, 'merge-base', '--is-ancestor', sha, branch) === null) return { error: `reviewed commit ${m[2]} is not on ${branch}` };
  const after = Number(git(cwd, 'rev-list', '--count', `${sha}..${branch}`));
  return { line: `Independent review: correct at ${sha.slice(0, 12)}${after ? `, ${after} commit(s) added after the review` : ''}` };
}

// Changed lines of code (tests, docs and data left out), or null when git cannot say.
export function codeLines(cwd, base, branch) {
  const out = git(cwd, 'diff', '--numstat', '--no-renames', `${base}...${branch}`);
  if (out === null) return null;
  let n = 0;
  for (const row of out.split('\n').filter(Boolean)) {
    const [add, del, file] = row.split('\t');
    if (!NOT_CODE.test(file)) n += (Number(add) || 0) + (Number(del) || 0);
  }
  return n;
}

export function sizeWarning(n) {
  if (n === null || n <= SOFT_LINE_LIMIT) return null;
  return `warning: ${n} changed code lines, above the soft limit of ${SOFT_LINE_LIMIT}; split it into stacked sessions, or say in the body why it stays whole`;
}

// The body gh posts: the author's file plus the review section, in a new file so
// the author's file stays as written.
export function bodyWithReview(bodyFile, line) {
  const out = path.join(mkdtempSync(path.join(os.tmpdir(), 'vivera-pr-')), 'body.md');
  writeFileSync(out, `${readFileSync(bodyFile, 'utf8').trimEnd()}\n\n## Review record\n\n- ${line}\n`);
  return out;
}
