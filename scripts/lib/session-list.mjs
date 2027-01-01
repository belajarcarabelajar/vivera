// scripts/lib/session-list.mjs
//
// Turns the PR registry into the short list a person needs: one row per plan that
// is not finished, the ones waiting on the owner first. Everything here is pure;
// scripts/sessions.mjs reads the files. `pr-registry.mjs status` prints every record
// ever claimed (1,947 on 2027-01-02), so an unfinished one could not be found in it.

import { countSteps } from '../../.claude/hooks/require-progress-meter.mjs';
import { prLabel } from './registry-extra.mjs';

export const QUIET_MS = 24 * 60 * 60 * 1000;
// A plan with no open session and no activity for this long is counted in one line instead of listed.
export const OLD_MS = 30 * QUIET_MS;
export const ENDED = new Set(['merged', 'closed']);
const FINISHED = /^(?:complete|completed|done|superseded|abandoned|cancelled|closed)\b/i;

// Sort order of the list: what waits on a person comes first.
export const KINDS = ['needs', 'quiet', 'running', 'close', 'unclear'];

const TEXT = {
  en: {
    needs: 'NEEDS YOU', quiet: 'QUIET', running: 'RUNNING', close: 'CLOSE IT', unclear: 'UNCLEAR',
    question: 'a question waits for your answer', pr: (p) => `PR ${p} is open`,
    finished: (n) => `plan finished, ${n} session(s) still open`, noPlan: 'plan file not found', noSteps: 'no steps in the plan', allDone: 'all steps ticked, plan not closed',
    lost: (n) => `${n} plans of ended sessions have no file here, so their steps cannot be checked`,
    now: 'just now', hours: (n) => `${n} h`, days: (n) => `${n} d`, empty: 'No unfinished sessions.', old: (n) => `${n} more without activity for over 30 days: --all shows them`, total: (n, needs) => `${n} unfinished, ${needs} waiting on you`,
  },
  id: {
    needs: 'BUTUH LU', quiet: 'DIAM', running: 'JALAN', close: 'TUTUP', unclear: 'NGGAK JELAS',
    question: 'ada pertanyaan yang belum lu jawab', pr: (p) => `PR ${p} masih terbuka`,
    finished: (n) => `rencana beres, ${n} sesi masih terbuka`, noPlan: 'rencana nggak ketemu', noSteps: 'rencana tanpa langkah', allDone: 'semua langkah dicentang, rencana belum ditutup',
    lost: (n) => `${n} rencana dari sesi lama berkasnya nggak ada, jadi langkahnya nggak bisa dicek`,
    now: 'baru saja', hours: (n) => `${n} jam`, days: (n) => `${n} hari`, empty: 'Nggak ada sesi yang belum beres.', old: (n) => `${n} lagi diam lebih dari 30 hari: tampilkan dengan --all`, total: (n, needs) => `${n} belum beres, ${needs} nunggu lu`,
  },
};
export const LANGS = Object.keys(TEXT);

const nameOf = (p) => String(p ?? '').split('/').filter(Boolean).pop() ?? '-';

/**
 * The copy of a plan to believe. Checkouts go stale in both directions (a worktree behind main, a
 * main behind its worktree or origin), and ticks are only ever added: a finished copy wins, then the
 * one with the most steps done.
 */
export function bestCopy(copies) {
  const rank = (c) => (FINISHED.test(c.status ?? '') ? Infinity : countSteps(c.text).done);
  return copies.reduce((best, c) => (best && rank(best) >= rank(c) ? best : c), null);
}
export const isFinished = (copy) => FINISHED.test(copy.status ?? '');

/**
 * One row per unfinished plan. readPlan(sessions) gives { text, status } or null;
 * lastActive(plan, sessions) a time in ms; waiting holds the plans with an unanswered question.
 * asks are the other waiting transcripts ({ plan, where, last }): each gets a row of its own when no
 * listed plan covers it. onLost is called for each ended plan that has no file to check.
 */
export function buildRows({ sessions, readPlan, lastActive, waiting = new Set(), asks = [], onLost = () => {}, now = Date.now() }) {
  const plans = new Map();
  for (const s of sessions) plans.set(s.plan, [...(plans.get(s.plan) ?? []), s]);
  const rows = [];
  for (const [plan, list] of plans) {
    const open = list.filter((s) => !ENDED.has(s.state));
    const file = readPlan(list);
    const finished = Boolean(file) && isFinished(file);
    if (!open.length && !file) onLost(plan);
    if (!open.length && (finished || !file)) continue;
    const { done, total, current } = file ? countSteps(file.text) : { done: 0, total: 0, current: null };
    const last = lastActive(plan, list);
    const prs = open.filter((s) => s.state === 'open');
    const asked = waiting.has(plan);
    let kind = now - last > QUIET_MS ? 'quiet' : 'running';
    if (!file && kind === 'quiet') kind = 'unclear';
    else if (finished) kind = 'close';
    if (asked || prs.length) kind = 'needs';
    const repos = [...new Set(list.map((s) => nameOf(s.repo)))];
    rows.push({ plan, kind, repos, done, total, current, step: file && firstOpenStep(file.text, current), last, asked, prs: prs.map(prLabel), open, sessions: list, hasPlan: Boolean(file) });
  }
  const listed = new Set(rows.map((r) => r.plan));
  for (const a of asks.filter((x) => !listed.has(x.plan))) {
    rows.push({ plan: a.plan ?? a.where, kind: 'needs', repos: [a.where], done: 0, total: 0, current: null, last: a.last, asked: true, prs: [], open: [], sessions: [], hasPlan: false });
  }
  return rows.sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || b.last - a.last || a.plan.localeCompare(b.plan));
}

// The open step itself, not its task's heading: "Upload" stood for a comment due after the upload.
function nextStep({ current, step }) {
  const task = current?.match(/^Task\s+([\w.-]+)/)?.[1];
  return step ? `${task ? `${task}: ` : ''}${step.replace(/^(?:\*\*)?Step\s+[\w.]+(?:\*\*)?\s*[:.]\s*/i, '')}` : current;
}

function firstOpenStep(text, current) {
  const from = current ? text.indexOf(current) : -1;
  return from < 0 ? null : (text.slice(from).match(/^\s*[-*+]\s+\[ \]\s+(.+)$/m)?.[1].trim() ?? null);
}

function reason(row, t) {
  if (row.asked) return t.question;
  if (row.prs.length) return t.pr(row.prs.join(', '));
  if (row.kind === 'close') return t.finished(row.open.length);
  if (!row.hasPlan) return t.noPlan;
  return nextStep(row) ?? (row.total ? t.allDone : t.noSteps);
}

export function age(ms, t) {
  const hours = Math.floor(ms / 3600000);
  if (hours < 1) return t.now;
  return hours < 48 ? t.hours(hours) : t.days(Math.floor(hours / 24));
}

const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const plain = (plan) => plan.replace(/^\d{4}-\d{2}-\d{2}-/, '');

export function renderList(all, { lang = 'en', now = Date.now(), showOld = false, lost = 0 } = {}) {
  const t = TEXT[lang];
  const rows = showOld ? all : all.filter((r) => r.open.length || r.asked || now - r.last <= OLD_MS);
  const hidden = all.length - rows.length;
  const tail = [...(hidden ? [t.old(hidden)] : []), ...(lost ? [t.lost(lost)] : [])];
  if (!rows.length) return [t.empty, ...tail].join('\n');
  const cells = rows.map((r) => [
    t[r.kind], cut(plain(r.plan), 34), r.repos.length > 1 ? `${r.repos[0]} +${r.repos.length - 1}` : r.repos[0],
    r.total ? `${r.done}/${r.total}` : '-', cut(reason(r, t), 48), age(now - r.last, t),
  ]);
  const width = cells[0].map((_, i) => Math.max(...cells.map((c) => c[i].length)));
  const lines = cells.map((c) => c.map((v, i) => v.padEnd(width[i])).join('  ').trimEnd());
  return [...lines, '', t.total(rows.length, rows.filter((r) => r.kind === 'needs').length), ...tail].join('\n');
}

/** The detail view: each session of the plan that has not ended, and the next step. */
export function renderDetail(row, { lang = 'en', now = Date.now() } = {}) {
  const t = TEXT[lang];
  const out = [`${t[row.kind]}  ${row.plan}`, `  ${row.done}/${row.total}  ${reason(row, t)}  (${age(now - row.last, t)})`];
  for (const s of row.sessions) out.push(`  ${s.state.padEnd(9)} ${prLabel(s).padEnd(6)} ${s.session}  ${ENDED.has(s.state) ? '' : s.worktree}`.trimEnd());
  return out.join('\n');
}

const CLAIM = /pr-registry\.mjs\s+claim\b[^\n]*?--plan[\s=]+["']?(?:[^\s"']*\/)?([\w-]+)/g;
// A companion file (`<plan>.evidence.md`) belongs to its plan.
const PLAN_FILE = /docs\/code-plan\/plans\/([\w-]+)(?:\.[\w-]+)*\.md/g;
const ASKS = /\btools\.AskUserQuestion\(/;

/**
 * What one transcript says: the plan it works from (its last plan write or claim) and
 * whether its last question is still unanswered. A question asked from a REPL script is
 * recorded only once it is answered, so until then the script that asks is the evidence, and any
 * later tool call except Poll shows that the session went on working.
 */
export function readSignals(text, { planWrites, planOnly = false }) {
  const relevant = planOnly ? /code-plan\/plans|pr-registry/ : /"type":"(?:user|assistant)"/;
  let plan = null;
  let pending = null;
  for (const line of text.split('\n')) {
    if (!relevant.test(line)) continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (rec.isSidechain) continue;
    const content = rec.message?.content;
    if (rec.type === 'user') {
      // Typed text ends the wait: the owner moved on without using the options. Notices and summaries are not typed.
      const typed = typeof content === 'string' && !rec.isMeta && !rec.isCompactSummary && !/^\s*(?:<task-notification>|\[SYSTEM NOTIFICATION)/.test(content);
      if (typeof content === 'string' ? typed : content?.some?.((b) => b.type === 'tool_result' && b.tool_use_id === pending)) pending = null;
      continue;
    }
    if (rec.type !== 'assistant' || !Array.isArray(content)) continue;
    for (const b of content) {
      if (b.type !== 'tool_use') continue;
      const code = [b.input?.code, b.input?.command].filter((v) => typeof v === 'string').join('\n');
      const named = [...planWrites(b.name, b.input).matchAll(PLAN_FILE), ...code.matchAll(CLAIM)].pop();
      if (named) plan = named[1];
      if (b.name === 'AskUserQuestion') pending = b.id;
      else if (b.name === 'REPL' && ASKS.test(code)) pending = 'repl';
      else if (pending === 'repl' && b.name !== 'Poll') pending = null;
    }
  }
  return { plan, waiting: pending !== null };
}
