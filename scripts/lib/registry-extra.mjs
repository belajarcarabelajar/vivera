// scripts/lib/registry-extra.mjs
//
// The pull requests a session opens after its main one. The main PR stays in `pr`
// and drives the session state; each later one is an entry of `extra_prs`:
// { number, branch, state: open|merged|closed, recorded_at, merged_at?, closed_at? }.
// The field is absent until the first extra, so an older registry file is unchanged.
//
// Everything here is pure: mutateRegistry calls a mutation again on a conflict, so
// times and GitHub answers are read by the caller and passed in.

import path from 'node:path';
import { transition } from '../pr-registry.mjs';
import { refNameProblem } from './sync-guards.mjs';

const EXTRA_STATES = ['open', 'merged', 'closed'];
const HOLDS_EXTRA = ['verified', 'open', 'merged'];

const isPrNumber = (n) => Number.isInteger(n) && n > 0;

export const openExtras = (s) => (s.extra_prs ?? []).filter((e) => e.state === 'open');

// The PR column of `status`: the main number, then each extra.
export const prLabel = (s) => [s.pr ? `#${s.pr}` : '-', ...(s.extra_prs ?? []).map((e) => `+#${e.number}`)].join(' ');

// Checked at load like the session's own refs, because the number reaches gh argv.
export function assertExtras(s, where) {
  if (s.extra_prs === undefined) return;
  const ok = (e) => isPrNumber(e?.number) && !refNameProblem(e.branch) && EXTRA_STATES.includes(e.state);
  if (!Array.isArray(s.extra_prs) || !s.extra_prs.every(ok)) {
    throw new Error(`PR registry ${where}: session ${s.session} has a malformed extra_prs entry (${JSON.stringify(s.extra_prs)}); each needs a number, a valid branch and a state of ${EXTRA_STATES.join('/')}`);
  }
}

// A session claimed before `repo` was recorded is matched by the `<repo>-wt` directory
// that holds its worktree.
function sameRepository(a, b) {
  if (a.repo && b.repo) return a.repo === b.repo;
  return path.dirname(a.worktree) === path.dirname(b.worktree);
}

const holdsBranch = (o, branch) => o.branch === branch || openExtras(o).some((e) => e.branch === branch);

// What `pr --extra` and `open --branch` both ask before a branch becomes an extra PR.
function assertExtraBranch(sessions, s, branch) {
  if (!HOLDS_EXTRA.includes(s.state)) {
    throw new Error(`session "${s.session}" is ${s.state}; an extra PR needs a session that is ${HOLDS_EXTRA.join(', ')}`);
  }
  if (!s.pr) throw new Error(`session "${s.session}" has no main PR yet; record that one first, without --extra or --branch`);
  const why = refNameProblem(branch);
  if (why) throw new Error(`branch ${JSON.stringify(branch)} ${why}`);
  if (branch === s.branch || branch === s.base) throw new Error(`branch ${branch} is the session's own ${branch === s.base ? 'base' : 'branch'}; an extra PR needs another branch`);
  const owner = sessions.find((o) => o.session !== s.session && holdsBranch(o, branch) && sameRepository(o, s));
  if (owner) throw new Error(`branch ${branch} belongs to session "${owner.session}"; an extra PR of "${s.session}" needs a branch of its own`);
}

// The slot as `open --branch` checks it: the session under the other branch. The gate
// waiver recorded with `verified` speaks for the session branch only, so the extra has
// none unless this call gives one.
export function extraTarget(sessions, s, { branch, waiver }) {
  assertExtraBranch(sessions, s, branch);
  return { ...s, branch, gate_waiver: waiver };
}

// A repository can restart its numbers at #1, so a number another session finished with
// long ago names a different pull request.
const REUSE_AFTER_MS = 7 * 86400000;

const notReusable = (r, at) => !(Date.parse(at) - Date.parse(r.merged_at ?? r.closed_at) > REUSE_AFTER_MS);
const holdsAsExtra = (o, number, at) => (o.extra_prs ?? []).some((e) => e.number === number && notReusable(e, at));
const holdsNumber = (o, number, at) => (o.pr === number && notReusable(o, at)) || holdsAsExtra(o, number, at);

export function assertPrNumber(number) {
  if (!isPrNumber(number)) throw new Error(`PR number must be a positive integer, got ${JSON.stringify(number)}`);
}

// For a main PR number. Two sessions with one main number stay allowed, as before extras.
export function assertNotExtra(sessions, s, number, at) {
  const owner = sessions.find((o) => holdsAsExtra(o, number, at) && sameRepository(o, s));
  if (owner) throw new Error(`session "${owner.session}" already records PR #${number} as an extra; refusing to record it as the main PR of "${s.session}"`);
}

export function addExtra(registry, sessionId, { number, branch, at }) {
  assertPrNumber(number);
  return transition(registry, sessionId, (s) => {
    assertExtraBranch(registry.sessions, s, branch);
    const own = s.pr === number || (s.extra_prs ?? []).some((e) => e.number === number);
    const owner = own ? s : registry.sessions.find((o) => holdsNumber(o, number, at) && sameRepository(o, s));
    if (owner) throw new Error(`session "${owner.session}" already records PR #${number}; refusing to record it again as an extra of "${s.session}"`);
    return { ...s, extra_prs: [...(s.extra_prs ?? []), { number, branch, state: 'open', recorded_at: at }] };
  });
}

// What GitHub says about each extra that is still open. `read(session, number, branch)`
// answers { pr, slug } or { error }. A finished session is read too: its extras outlive it.
export function readExtras(sessions, read) {
  const found = { facts: new Map(), lines: [], read: 0, merged: 0, closed: 0, skipped: 0 };
  for (const s of sessions) {
    const patches = new Map();
    for (const e of openExtras(s)) {
      found.read++;
      const { pr, slug, error } = read(s, e.number, e.branch);
      const name = `${s.session} extra (PR #${e.number}`;
      if (error || !['OPEN', 'MERGED', 'CLOSED'].includes(pr.state)) {
        found.skipped++;
        found.lines.push(`skipped ${name}): ${error ?? `unexpected GitHub state ${JSON.stringify(pr.state)}`}`);
      } else if (pr.state !== 'OPEN') {
        const state = pr.state.toLowerCase();
        const at = state === 'merged' ? pr.mergedAt : pr.closedAt;
        found[state]++;
        found.lines.push(`${state} ${name} on ${slug}) at ${at}`);
        patches.set(e.number, { state, [`${state}_at`]: at });
      }
    }
    if (patches.size) found.facts.set(s.session, patches);
  }
  return found;
}

// Re-checked at write time, like applyReconcile: an extra that finished since the read
// keeps what it has now.
export function applyExtras(registry, facts) {
  const apply = (s) => {
    const patches = facts.get(s.session);
    if (!patches || !s.extra_prs) return s;
    return { ...s, extra_prs: s.extra_prs.map((e) => (e.state === 'open' ? { ...e, ...patches.get(e.number) } : e)) };
  };
  return { ...registry, sessions: registry.sessions.map(apply) };
}
