// scripts/lib/registry-evidence.mjs
//
// What a session must show before the registry moves it: a green gate receipt for
// `verified`, and a review (or a stated reason for none) for `open`. Both used to
// rest on the agent's word: five pull requests were merged with a red gate, and
// none recorded who reviewed it (audit 2026-12-24).

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readReceipt, receiptProblem } from './gate-receipt.mjs';
import { gitText } from './git.mjs';
import { refusalLines, tickCheck } from './registry-step-ticks.mjs';

// Above this many changed code lines a pull request is split. 49% of larger ones needed a fix
// within 4 days, 4% of the others (82 pull requests in five repositories, 2026-12-25 to 28).
export const SIZE_LIMIT = 400;
// Above this many changed code lines the author's own review is not enough. A judgment call:
// 12 of 24 pull requests that let a defect through had no recorded review (2026-12-24).
export const SELF_REVIEW_LIMIT = 50;
const NOT_CODE = /(?:^|\/)(?:docs?|evidence|node_modules|dist|__tests__|tests?|e2e|evals?)\/|\.(?:test|spec)\.[a-z]+$|\.(?:md|mdx|txt|lock|lockb|json|jsonl|csv|svg|png|jpg|webp|snap)$/i;
const NOT_CODE_OR_CONFIG = new RegExp(`${NOT_CODE.source}|\\.(?:ya?ml|toml)$`, 'i');

// The trimmed output, or null when git exits non-zero, which is an answer here.
function gitOrNull(cwd, ...args) {
  try {
    return gitText(cwd, args).trim();
  } catch {
    return null;
  }
}

// dup-defs: allow a flag given without a value arrives as true and must count as empty here
export const oneLine = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');

// The gate state of the commit that would be pushed: the tip of the session branch, read in
// `repo`, because the worktree can be unmounted or on another commit. null when the repository
// writes no receipts: it has its own gate, and refusing it would block every session it runs.
// A branch that does not exist gives null too, and there is nothing to push then.
function gateState(session, repo) {
  const head = gitOrNull(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${session.branch}`);
  if (!head || gitOrNull(repo, 'cat-file', '-e', `${head}:scripts/lib/gate-receipt.mjs`) === null) return null;
  const receipt = readReceipt(repo, head);
  // A gate against HEAD or a side branch tests less than the pull request changes.
  const base = `origin/${session.base}`;
  const problem = receiptProblem(receipt) ?? (receipt.base === base ? null : `the gate compared with ${receipt.base}, not ${base}`);
  return { head, receipt, problem };
}

// null when the gate is green or waived, else the lines to print. A waiver covers a gate that did
// not run, so one recorded earlier cannot carry a later red commit.
export function gateRefusal(session, { repo, waiver, waive = `state ${session.session} verified --gate-waiver "<reason>" (recorded in the slot)` }) {
  const gate = gateState(session, repo);
  const red = Boolean(gate?.receipt?.code);
  if (!gate?.problem || (oneLine(waiver) && !red)) return null;
  return [
    `session "${session.session}" has no green gate for ${gate.head.slice(0, 12)}: ${gate.problem}`,
    'Commit, then run in the worktree: bun run gate:cloud (pushed branch) or bun run ci:targeted.',
    `If the gate cannot run: ${waive}.`,
  ];
}

// The gate line for the pull request body, or null for a repository without receipts.
export function gateLine(session, repo) {
  const gate = gateState(session, repo);
  if (!gate) return null;
  if (gate.problem) return `Gate waived: ${oneLine(session.gate_waiver)} (${gate.problem})`;
  const waived = (gate.receipt.waived ?? []).map((w) => `, ${w.suite} waived: ${w.reason}`).join('');
  return `Gate: green at ${gate.head.slice(0, 12)} (${gate.receipt.source})${waived}`;
}

// Everything `verified` asks for, in the order a session does it.
export function verifiedRefusal(session, flags, rootDir) {
  if (!flags['no-step-ticks']) {
    const ticks = tickCheck(session);
    if (!ticks.ticked) return refusalLines(session, ticks);
  }
  return gateRefusal(session, { repo: session.repo ?? rootDir, waiver: flags['gate-waiver'] });
}

// A self-review: enough for a small change, and for a larger one only with the owner's words.
function selfReviewEvidence({ reason, waiver, lines, base }) {
  if (lines === null) return { error: `cannot count the changed lines against ${base}, so --self-review is not accepted; run git fetch and open again` };
  const line = `No independent review: ${reason}`;
  if (lines <= SELF_REVIEW_LIMIT) return { line };
  if (waiver) return { line: `${line} (${lines} changed code lines, allowed by the owner: "${waiver}")` };
  return {
    error: [
      `--self-review covers at most ${SELF_REVIEW_LIMIT} changed code lines and this change has ${lines} (tests, docs and data left out)`,
      'Dispatch an independent reviewer and pass --review correct@<sha>.',
      'Only when the owner said to skip it: add --owner-waiver "<their words>" (written in the PR body).',
    ].join('\n'),
  };
}

// The review line for the pull request body, or an error that says what to pass.
export function reviewEvidence({ review, selfReview, ownerWaiver, cwd, branch, base }) {
  const how = 'open needs --review correct@<sha> (an independent reviewer\'s verdict) or --self-review "<reason>"';
  if (review && selfReview) return { error: 'pass --review or --self-review, not both' };
  if (oneLine(selfReview)) return selfReviewEvidence({ reason: oneLine(selfReview), waiver: oneLine(ownerWaiver), lines: codeLines(cwd, base, branch), base });
  if (!review) return { error: how };
  const m = /^(correct|not-correct)@([0-9a-f]{7,40})$/.exec(review);
  if (!m) return { error: `${how}; got ${JSON.stringify(review)}` };
  if (m[1] === 'not-correct') return { error: 'the review verdict is not-correct; fix the blocking findings and review again before opening' };
  const sha = gitOrNull(cwd, 'rev-parse', '--verify', '--quiet', `${m[2]}^{commit}`);
  if (!sha || gitOrNull(cwd, 'merge-base', '--is-ancestor', sha, branch) === null) return { error: `reviewed commit ${m[2]} is not on ${branch}` };
  if (gitOrNull(cwd, 'merge-base', '--is-ancestor', sha, base) !== null) return { error: `reviewed commit ${m[2]} is already on ${base}, so the review read none of this session's commits` };
  const after = Number(gitOrNull(cwd, 'rev-list', '--count', `${sha}..${branch}`));
  return { line: `Independent review: correct at ${sha.slice(0, 12)}${after ? `, ${after} commit(s) added after the review` : ''}` };
}

// Changed lines of code (tests, docs and data left out), or null when git cannot say.
// dup-defs: allow the measurement in followup-fixes also leaves out source in data/ and plans/ folders
export function codeLines(cwd, base, branch, { renames = '--no-renames', skip = NOT_CODE } = {}) {
  const out = gitOrNull(cwd, 'diff', '--numstat', '-z', renames, `${base}...${branch}`);
  if (out === null) return null;
  const fields = out.split('\0');
  let n = 0;
  for (let i = 0; i < fields.length - 1; i++) {
    const [add, del, name] = fields[i].split('\t');
    // A rename leaves the name empty and puts the old and the new name in the next two fields.
    const file = name || fields[i += 2];
    if (!skip.test(file)) n += (Number(add) || 0) + (Number(del) || 0);
  }
  return n;
}

// The size of a pull request: config is left out too, and a pure move counts 0.
export const prCodeLines = (cwd, base, branch) => codeLines(cwd, base, branch, { renames: '--find-renames', skip: NOT_CODE_OR_CONFIG });

// {} for a change within the limit, the body line for a larger one the owner allowed, else an error.
export function sizeEvidence({ lines, waiver, base }) {
  if (lines === null) return { error: `cannot count the changed lines against ${base}; run git fetch and open again` };
  if (lines <= SIZE_LIMIT) return {};
  const words = oneLine(waiver);
  if (words) return { line: `Size: ${lines} changed code lines, above the limit of ${SIZE_LIMIT}, allowed by the owner: "${words}"` };
  return {
    error: [
      `a pull request holds at most ${SIZE_LIMIT} changed code lines and this change has ${lines} (tests, docs, data and config left out)`,
      'Split it into sessions that merge in turn (claim --depends-on <session>); a part built on an unmerged one counts the lines of both.',
      'Only when the owner said to keep it whole: add --size-waiver "<their words>" (written in the PR body).',
    ].join('\n'),
  };
}

// The body gh posts: the author's file plus the review section, in a new file so
// the author's file stays as written.
export function bodyWithReview(bodyFile, lines) {
  const out = path.join(mkdtempSync(path.join(os.tmpdir(), 'vivera-pr-')), 'body.md');
  writeFileSync(out, `${readFileSync(bodyFile, 'utf8').trimEnd()}\n\n## Review record\n\n${lines.map((l) => `- ${l}\n`).join('')}`);
  return out;
}
