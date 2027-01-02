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
export const KINDS = ['needs', 'quiet', 'running', 'waiting', 'close', 'unclear'];

const TEXT = {
  en: {
    needs: 'NEEDS YOU', quiet: 'QUIET', running: 'RUNNING', waiting: 'WAITS FOR DATE', until: (d) => `until ${d}: `, close: 'CLOSE IT', unclear: 'UNCLEAR',
    question: 'a question waits for your answer', pr: (p) => `PR ${p} is open`,
    finished: (n) => `plan finished, ${n} session(s) still open`, noPlan: 'plan file not found', savedOnly: 'no plan file, its request is saved', request: 'saved request', noSteps: 'no steps in the plan', allDone: 'all steps ticked, plan not closed',
    lost: (n) => `${n} plans of ended sessions have no file here, so their steps cannot be checked`,
    now: 'just now', hours: (n) => `${n} h`, days: (n) => `${n} d`, empty: 'No unfinished sessions.', old: (n) => `${n} more without activity for over 30 days: --all shows them`, total: (n, needs) => `${n} unfinished, ${needs} waiting on you`,
  },
  id: {
    needs: 'BUTUH LU', quiet: 'DIAM', running: 'JALAN', waiting: 'NUNGGU TANGGAL', until: (d) => `sampai ${d}: `, close: 'TUTUP', unclear: 'NGGAK JELAS',
    question: 'ada pertanyaan yang belum lu jawab', pr: (p) => `PR ${p} masih terbuka`,
    finished: (n) => `rencana beres, ${n} sesi masih terbuka`, noPlan: 'rencana nggak ketemu', savedOnly: 'tanpa berkas rencana, permintaannya tersimpan', request: 'permintaan tersimpan', noSteps: 'rencana tanpa langkah', allDone: 'semua langkah dicentang, rencana belum ditutup',
    lost: (n) => `${n} rencana dari sesi lama berkasnya nggak ada, jadi langkahnya nggak bisa dicek`,
    now: 'baru saja', hours: (n) => `${n} jam`, days: (n) => `${n} hari`, empty: 'Nggak ada sesi yang belum beres.', old: (n) => `${n} lagi diam lebih dari 30 hari: tampilkan dengan --all`, total: (n, needs) => `${n} belum beres, ${needs} nunggu lu`,
  },
};
export const LANGS = Object.keys(TEXT);

// A saved text may hold signs that move the cursor or hide a line in a terminal.
const printable = (text) => text.replace(/[^\P{Cc}\n\t]/gu, '');
// A light-path session has no plan file, so its saved request is what says what it is about.
const hasRequest = (sessions) => sessions.some((s) => s.request);
const nameOf = (p) => String(p ?? '').split('/').filter(Boolean).pop() ?? '-';

/**
 * The copy of a plan to believe. Checkouts go stale in both directions (a worktree behind main, a
 * main behind its worktree or origin), and steps and ticks are only ever added: the copy with the most
 * steps wins, then a finished one, then the most ticks. An old finished copy therefore cannot hide a
 * plan that was reopened with new steps.
 */
export function bestCopy(copies) {
  const rank = (c) => {
    const { total, done } = countSteps(c.text);
    return [total, isFinished(c) ? 1 : 0, done];
  };
  const newer = (a, b) => {
    const [x, y] = [rank(a), rank(b)];
    const i = x.findIndex((v, k) => v !== y[k]);
    return i >= 0 && x[i] > y[i];
  };
  return copies.reduce((best, c) => (!best || newer(c, best) ? c : best), null);
}
export const isFinished = (copy) => FINISHED.test(copy.status ?? '');

/**
 * One row per unfinished plan. readPlan(sessions) gives { text, status } or null;
 * lastActive(plan, sessions) a time in ms; waiting holds the plans with an unanswered question.
 * asks are the other waiting transcripts ({ plan, id, where, last }): each gets a row of its own when no
 * listed plan covers it, named by its plan or its session id. onLost is called for each ended plan that has no file to check.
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
    if (!file && kind === 'quiet' && !hasRequest(open)) kind = 'unclear';
    else if (finished) kind = 'close';
    const step = file && firstOpenStep(file.text, current);
    if (asked || prs.length) kind = 'needs';
    const due = kind === 'quiet' ? dueDate(step, now) : null;
    if (due) kind = 'waiting';
    const repos = [...new Set(list.map((s) => nameOf(s.repo)))];
    rows.push({ plan, kind, repos, done, total, current, step, due, last, asked, prs: prs.map(prLabel), open, sessions: list, hasPlan: Boolean(file) });
  }
  const listed = new Set(rows.map((r) => r.plan));
  for (const a of asks.filter((x) => !listed.has(x.plan))) {
    rows.push({ plan: a.plan ?? `session ${a.id.slice(0, 8)}`, id: a.id, dir: a.dir, kind: 'needs', repos: [a.where], done: 0, total: 0, current: null, last: a.last, asked: true, prs: [], open: [], sessions: [], hasPlan: false });
  }
  return rows.sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || (a.due ?? '').localeCompare(b.due ?? '') || b.last - a.last || a.plan.localeCompare(b.plan));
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

// Plans are written in English or Indonesian.
const MONTHS = ['january januari', 'february februari', 'march maret', 'april', 'may mei', 'june juni', 'july juli', 'august agustus', 'september', 'october oktober', 'november', 'december desember'].map((m) => m.split(' '));
const two = (n) => String(n).padStart(2, '0');

/** The last day a step names (`2027-01-05` or `5 January 2027`, not a date inside a file name), or null once that day is over. */
function dueDate(step, now) {
  const text = step ?? '';
  const days = [...text.matchAll(/(?<![\w/-])\d{4}-\d{2}-\d{2}(?![\w/-])/g)].map(([d]) => d);
  for (const [, d, m, y] of text.matchAll(/\b(\d{1,2}) ([a-z]+) (\d{4})\b/gi)) {
    const month = MONTHS.findIndex((names) => names.includes(m.toLowerCase())) + 1;
    if (month) days.push(`${y}-${two(month)}-${two(d)}`);
  }
  const last = days.sort().pop();
  const at = new Date(now);
  return last >= `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}` ? last : null;
}

function reason(row, t) {
  if (row.asked) return t.question;
  if (row.prs.length) return t.pr(row.prs.join(', '));
  if (row.kind === 'close') return t.finished(row.open.length);
  if (!row.hasPlan) return hasRequest(row.open) ? t.savedOnly : t.noPlan;
  if (row.kind === 'waiting') return t.until(row.due) + nextStep(row);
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
  const rows = showOld ? all : all.filter((r) => r.open.length || r.asked || r.kind === 'waiting' || now - r.last <= OLD_MS);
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

/** The detail view: each session of the plan, the next step, and for an open session its branch and saved request. */
export function renderDetail(row, { lang = 'en', now = Date.now() } = {}) {
  const t = TEXT[lang];
  const out = [`${t[row.kind]}  ${row.plan}`, `  ${row.done}/${row.total}  ${reason(row, t)}  (${age(now - row.last, t)})`];
  for (const s of row.sessions) {
    const ended = ENDED.has(s.state);
    out.push(`  ${s.state.padEnd(9)} ${prLabel(s).padEnd(6)} ${s.session}  ${ended ? '' : s.worktree}`.trimEnd());
    if (!ended) out.push(`  branch: ${s.branch}`);
    if (!ended && s.request) out.push(`  ${t.request}:`, printable(s.request).trimEnd().replace(/^/gm, '    '));
  }
  if (row.id) out.push(`  ${row.dir ? `cd ${row.dir} && ` : ''}claude --resume ${row.id}`);
  return out.join('\n');
}

const CLAIM = /pr-registry\.mjs\s+claim\b[^\n]*?--plan[\s=]+["']?(?:[^\s"']*\/)?([\w.-]+)/g;
const PLAN_FILE = /docs\/code-plan\/plans\/([\w.-]+)\.md/g;
const ASKS = /\btools\.AskUserQuestion\(/;
const DISPATCHED = /\(dispatched #(\d+)\)/;
const SCRIPT_END = /<event\b[^>]*\bkind="repl-eval"[^>]*>/g;

// A companion file (`<plan>.evidence.md`) belongs to its plan, but a plan id may hold a dot itself (`v2.1-setup`).
function planOf(name, known) {
  const id = name.replace(/\.md$/, '');
  if (known.has(id)) return id;
  const plan = id.replace(/(?:\.[a-z][a-z-]*)+$/i, '');
  return known.has(id.split('.')[0]) ? id.split('.')[0] : plan;
}
const textOf = (content) => (typeof content === 'string' ? content : Array.isArray(content) ? content.map((b) => (typeof b === 'string' ? b : (b.text ?? textOf(b.content)))).join('\n') : '');

/**
 * What one transcript says: the plan it works from (its last plan write or claim) and
 * whether a question is still unanswered. A question asked from a REPL script is recorded only once
 * it is answered, so until then the script that asks is the evidence. The session may work on in
 * other scripts meanwhile, so only the end of that script closes it.
 */
export function readSignals(text, { planWrites, planOnly = false, known = new Set() }) {
  const relevant = planOnly ? /code-plan\/plans|pr-registry/ : /"type":"(?:user|assistant)"/;
  let plan = null;
  let cwd = null;
  // Open questions by tool call: null for a direct one, else { eval }, the number of the script that asks.
  const pending = new Map();
  for (const line of text.split('\n')) {
    if (!relevant.test(line)) continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (rec.isSidechain) continue;
    cwd = rec.cwd ?? cwd;
    const content = rec.message?.content;
    if (rec.type === 'user') {
      if (pending.size) settle(rec, content, pending);
      continue;
    }
    if (rec.type !== 'assistant' || !Array.isArray(content)) continue;
    for (const b of content) {
      if (b.type !== 'tool_use') continue;
      const code = [b.input?.code, b.input?.command].filter((v) => typeof v === 'string').join('\n');
      // A claim always reaches the registry, so a name it does not hold is only text about a claim.
      const claims = [...code.matchAll(CLAIM)].map((m) => planOf(m[1], known)).filter((p) => known.has(p));
      plan = claims.pop() ?? [...planWrites(b.name, b.input).matchAll(PLAN_FILE)].map((m) => planOf(m[1], known)).pop() ?? plan;
      if (b.name === 'AskUserQuestion') pending.set(b.id, null);
      else if (b.name === 'REPL' && ASKS.test(code)) pending.set(b.id, { eval: null });
    }
  }
  return { plan, cwd, waiting: pending.size > 0 };
}

// Closes the questions that one user record answers.
function settle(rec, content, pending) {
  const text = textOf(content);
  const results = Array.isArray(content) ? content.filter((b) => b.type === 'tool_result') : [];
  // Typed text ends the wait: the owner moved on without using the options. Notices and summaries are not typed.
  if (!results.length && text && !rec.isMeta && !rec.isCompactSummary && !/^\s*(?:<task-notification>|\[SYSTEM NOTIFICATION|<event\b)/.test(text)) return pending.clear();
  for (const r of results) {
    if (!pending.has(r.tool_use_id)) continue;
    const script = pending.get(r.tool_use_id);
    const number = script && DISPATCHED.exec(textOf(r.content))?.[1];
    if (number) script.eval = number;
    else {
      pending.delete(r.tool_use_id);
      // An answer recorded inside a script belongs to the script that asked.
      if (!script) for (const [id, other] of pending) if (other) pending.delete(id);
    }
  }
  for (const [tag] of text.matchAll(SCRIPT_END)) {
    if (/\bstatus="late"/.test(tag)) continue;
    const ended = /\beval="(\d+)"/.exec(tag)?.[1];
    for (const [id, script] of pending) if (script?.eval === ended) pending.delete(id);
  }
}
