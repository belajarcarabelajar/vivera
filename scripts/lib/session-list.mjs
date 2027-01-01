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
const ENDED = new Set(['merged', 'closed']);
const FINISHED = /^(?:complete|completed|done|superseded|abandoned|cancelled|closed)\b/i;

// Sort order of the list: what waits on a person comes first.
export const KINDS = ['needs', 'quiet', 'running', 'close', 'unclear'];

const TEXT = {
  en: {
    needs: 'NEEDS YOU', quiet: 'QUIET', running: 'RUNNING', close: 'CLOSE IT', unclear: 'UNCLEAR',
    question: 'a question waits for your answer', pr: (p) => `PR ${p} is open`,
    finished: (n) => `plan finished, ${n} session(s) still open`, noPlan: 'plan file not found', noSteps: 'no steps in the plan', allDone: 'all steps ticked, plan not closed',
    now: 'just now', hours: (n) => `${n} h`, days: (n) => `${n} d`, empty: 'No unfinished sessions.', old: (n) => `${n} more without activity for over 30 days: --all shows them`, total: (n, needs) => `${n} unfinished, ${needs} waiting on you`,
  },
  id: {
    needs: 'BUTUH LU', quiet: 'DIAM', running: 'JALAN', close: 'TUTUP', unclear: 'NGGAK JELAS',
    question: 'ada pertanyaan yang belum lu jawab', pr: (p) => `PR ${p} masih terbuka`,
    finished: (n) => `rencana beres, ${n} sesi masih terbuka`, noPlan: 'rencana nggak ketemu', noSteps: 'rencana tanpa langkah', allDone: 'semua langkah dicentang, rencana belum ditutup',
    now: 'baru saja', hours: (n) => `${n} jam`, days: (n) => `${n} hari`, empty: 'Nggak ada sesi yang belum beres.', old: (n) => `${n} lagi diam lebih dari 30 hari: tampilkan dengan --all`, total: (n, needs) => `${n} belum beres, ${needs} nunggu lu`,
  },
};
export const LANGS = Object.keys(TEXT);

const nameOf = (p) => String(p ?? '').split('/').filter(Boolean).pop() ?? '-';

/**
 * One row per unfinished plan. readPlan(sessions) gives { text, status } or null;
 * lastActive(plan, sessions) a time in ms; waiting holds the plans with an unanswered question.
 */
export function buildRows({ sessions, readPlan, lastActive, waiting = new Set(), now = Date.now() }) {
  const plans = new Map();
  for (const s of sessions) plans.set(s.plan, [...(plans.get(s.plan) ?? []), s]);
  const rows = [];
  for (const [plan, list] of plans) {
    const open = list.filter((s) => !ENDED.has(s.state));
    const file = readPlan(list);
    const finished = Boolean(file) && FINISHED.test(file.status ?? '');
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
    rows.push({ plan, kind, repos, done, total, current, last, asked, prs: prs.map(prLabel), open, sessions: list, hasPlan: Boolean(file) });
  }
  return rows.sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || b.last - a.last || a.plan.localeCompare(b.plan));
}

function reason(row, t) {
  if (row.asked) return t.question;
  if (row.prs.length) return t.pr(row.prs.join(', '));
  if (row.kind === 'close') return t.finished(row.open.length);
  if (!row.hasPlan) return t.noPlan;
  return row.current?.replace(/^Task\s+/, '') ?? (row.total ? t.allDone : t.noSteps);
}

export function age(ms, t) {
  const hours = Math.floor(ms / 3600000);
  if (hours < 1) return t.now;
  return hours < 48 ? t.hours(hours) : t.days(Math.floor(hours / 24));
}

const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const plain = (plan) => plan.replace(/^\d{4}-\d{2}-\d{2}-/, '');

export function renderList(all, { lang = 'en', now = Date.now(), showOld = false } = {}) {
  const t = TEXT[lang];
  const rows = showOld ? all : all.filter((r) => r.open.length || r.asked || now - r.last <= OLD_MS);
  const hidden = all.length - rows.length;
  const tail = hidden ? [t.old(hidden)] : [];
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

const CLAIM = /pr-registry\.mjs\s+claim\b[^\n]*?--plan[\s=]+["']?([\w.-]+)/g;
const PLAN_FILE = /docs\/code-plan\/plans\/([\w.-]+?)\.md/g;
const ASKS = /\btools\.AskUserQuestion\(/;

/**
 * What one transcript says: the plan it works from (its last plan write or claim) and
 * whether its last question is still unanswered. A question asked from a REPL script is
 * recorded only once it is answered, so until then the script that asks is the evidence.
 */
export function readSignals(text, { planWrites }) {
  let plan = null;
  let pending = null;
  for (const line of text.split('\n')) {
    if (!/AskUserQuestion|code-plan\/plans|pr-registry|"type":"user"/.test(line)) continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (rec.isSidechain) continue;
    const content = rec.message?.content;
    if (rec.type === 'user') {
      // Typed text ends the wait: the owner moved on without using the options.
      if (typeof content === 'string' ? !rec.isMeta : content?.some?.((b) => b.type === 'tool_result' && b.tool_use_id === pending)) pending = null;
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
    }
  }
  return { plan, waiting: pending !== null };
}
