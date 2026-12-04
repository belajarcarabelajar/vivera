// scripts/lib/trace-sample.mjs
//
// Pure helpers behind scripts/trace-sample.mjs: find main Claude Code
// transcripts that loaded the pipeline, sample them by seed within repo and
// length strata, render one session with numbered turns and the active phase,
// and read the owner's notes table back into counts. Transcript text is only
// ever written to a file the caller names, never returned for printing.

import fs from 'node:fs';
import path from 'node:path';

export const PIPELINE = new Set(['vivera', 'vivera-rules', 'super-ultra-code-plan', 'sucp-rules']);
export const PHASES = {
  'vivera-brainstorm': 'design', 'sucp-brainstorm': 'design',
  'vivera-plan': 'plan', 'sucp-plan': 'plan',
  'vivera-tdd': 'tdd', 'sucp-tdd-debug': 'tdd',
  'vivera-ship': 'ship', 'sucp-verify-deliver': 'ship',
  'vivera-sweep': 'sweep', 'sucp-debt-sweep': 'sweep',
  'vivera-overnight': 'overnight', 'sucp-overnight': 'overnight',
};
const PHASE_ORDER = ['classify', 'design', 'plan', 'tdd', 'ship', 'sweep', 'overnight'];
const NOTES_COLS = ['#', 'session', 'repo', 'bucket', 'file', 'turn', 'phase', 'note', 'acceptable', 'mode'];

const COMMAND_RE = /<command-name>\/?([A-Za-z0-9_:-]+)<\/command-name>/g;
const BASE_DIR_RE = /Base directory for this skill: \S*\/skills\/([A-Za-z0-9_-]+)/g;
const REPL_SKILL_RE = /\bSkill\(\s*\{\s*skill\s*:\s*['"`]([A-Za-z0-9_:-]+)['"`]/g;

const REPO_GROUPS = ['vivera', 'bcb', 'social-media', 'Snipset'];

// The repo is the name between "-wt-" and "-wt" in a worktree dir, else what
// follows "-Proyek-", else the whole dir name; a group must match it as a whole
// dash-separated word, so a session name or a longer repo name never matches.
export function repoGroup(projectDir) {
  const name = path.basename(projectDir);
  const target = name.match(/-wt-(.+?)-wt(?:-|$)/)?.[1] ?? name.match(/-Proyek-(.+)$/)?.[1] ?? name;
  return REPO_GROUPS.find((g) => new RegExp(`(^|-)${g}(-|$)`).test(target)) ?? 'other';
}

export function lengthBucket(userTurns) {
  if (userTurns <= 10) return 'short';
  if (userTurns <= 40) return 'medium';
  return 'long';
}

const statOrNull = (p) => { try { return fs.statSync(p); } catch { return null; } };

// Only <root>/<project>/<id>.jsonl: subagent transcripts sit one level deeper.
// statSync follows symlinks, so a symlinked archive root or project dir works.
export function findTranscripts(roots, sinceMs) {
  const out = [];
  for (const root of roots) {
    let projects;
    try { projects = fs.readdirSync(root); } catch { continue; }
    for (const proj of projects.sort()) {
      const projDir = path.join(root, proj);
      if (!statOrNull(projDir)?.isDirectory()) continue;
      let names;
      try { names = fs.readdirSync(projDir); } catch { continue; }
      for (const name of names.sort()) {
        if (!name.endsWith('.jsonl')) continue;
        const file = path.join(projDir, name);
        const st = statOrNull(file);
        if (!st?.isFile() || st.mtimeMs < sinceMs) continue;
        out.push({ file, projectDir: projDir, mtimeMs: st.mtimeMs });
      }
    }
  }
  return out;
}

// Splits on '\n' only, as split('\n') did, so a stray '\r' stays in its line;
// the stream's utf8 decoder keeps a character cut across chunks whole. A chunk
// without a newline is appended rather than split, so one very long line is not
// copied again for every chunk it spans.
async function* readLines(file) {
  let rest = '';
  for await (const chunk of fs.createReadStream(file, { encoding: 'utf8', highWaterMark: 1 << 20 })) {
    const parts = chunk.split('\n');
    if (parts.length === 1) { rest += chunk; continue; }
    parts[0] = rest + parts[0];
    rest = parts.pop();
    yield* parts;
  }
  yield rest;
}

async function* readRecords(file) {
  for await (const line of readLines(file)) {
    if (!line) continue;
    let rec;
    try { rec = JSON.parse(line); } catch { continue; /* a torn last line is normal for a live session */ }
    yield rec;
  }
}

const contentItems = (rec) => {
  const c = rec?.message?.content;
  if (typeof c === 'string') return [{ type: 'text', text: c }];
  return Array.isArray(c) ? c : [];
};

// User-side text only: tool results can quote skill files without loading them.
function userText(rec) {
  if (rec.type !== 'user') return '';
  return contentItems(rec).filter((i) => i?.type === 'text' && typeof i.text === 'string').map((i) => i.text).join('\n');
}

function matchAll(re, text, into) {
  for (const m of text.matchAll(re)) into.push(m[1]);
}

// Skill names a record loads, by Skill tool_use, REPL tools.Skill, slash command or skill body.
export function skillLoads(rec) {
  const names = [];
  if (rec.type === 'assistant') {
    for (const item of contentItems(rec)) {
      if (item?.type !== 'tool_use') continue;
      if (item.name === 'Skill' && typeof item.input?.skill === 'string') names.push(item.input.skill);
      if (typeof item.input?.code === 'string') matchAll(REPL_SKILL_RE, item.input.code, names);
    }
  }
  const text = userText(rec);
  if (text) {
    matchAll(COMMAND_RE, text, names);
    matchAll(BASE_DIR_RE, text, names);
  }
  return names.map((n) => n.replace(/^.*:/, ''));
}

const NOISE_TAGS = ['system-reminder', 'task-notification', 'local-command-caveat', 'local-command-stdout', 'local-command-stderr', 'command-message', 'command-name'];
const NOISE_RE = new RegExp(`<(${NOISE_TAGS.join('|')})>[\\s\\S]*?</\\1>`, 'g');

// What the human typed: no tool results, skill bodies, reminders, notifications
// or bare slash-command echoes. Arguments typed after a slash command count.
export function humanText(rec) {
  if (rec.type !== 'user' || rec.isMeta) return '';
  const t = userText(rec);
  if (/^\s*Base directory for this skill:/.test(t)) return '';
  return t.replace(NOISE_RE, '').replace(/<command-args>([\s\S]*?)<\/command-args>/g, '$1').trim();
}

const isHumanTurn = (rec) => humanText(rec) !== '';

export async function scanRecords(recs) {
  let sessionId = null;
  let userTurns = 0;
  let qualifies = false;
  for await (const rec of recs) {
    if (sessionId === null && typeof rec.sessionId === 'string') sessionId = rec.sessionId;
    if (isHumanTurn(rec)) userTurns++;
    if (!qualifies && skillLoads(rec).some((s) => PIPELINE.has(s))) qualifies = true;
  }
  return { sessionId, userTurns, qualifies };
}

function hashSeed(seed) {
  let h = 2166136261;
  for (const ch of String(seed)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

function mulberry32(a) {
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(list, rand) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function sinceToMs(since) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(since))) return NaN;
  return Date.parse(since + 'T00:00:00Z');
}

export async function sampleSessions({ roots, since, n, seed }) {
  const files = findTranscripts(roots, sinceToMs(since));
  const bySession = new Map();
  let unreadable = 0;
  for (const f of files) {
    let scan;
    try { scan = await scanRecords(readRecords(f.file)); } catch { unreadable++; continue; }
    if (!scan.qualifies) continue;
    const sessionId = scan.sessionId ?? path.basename(f.file, '.jsonl');
    const prev = bySession.get(sessionId);
    if (prev && (prev.mtimeMs > f.mtimeMs || (prev.mtimeMs === f.mtimeMs && prev.file < f.file))) continue;
    bySession.set(sessionId, {
      sessionId, file: f.file, mtimeMs: f.mtimeMs,
      group: repoGroup(f.projectDir), bucket: lengthBucket(scan.userTurns), userTurns: scan.userTurns,
    });
  }
  const strata = new Map();
  for (const s of [...bySession.values()].sort((a, b) => (a.sessionId < b.sessionId ? -1 : 1))) {
    const key = s.group + '|' + s.bucket;
    if (!strata.has(key)) strata.set(key, []);
    strata.get(key).push(s);
  }
  const rand = mulberry32(hashSeed(seed));
  const queues = [...strata.keys()].sort().map((k) => shuffle(strata.get(k), rand));
  const picked = [];
  while (picked.length < n && queues.some((q) => q.length)) {
    for (const q of queues) if (q.length && picked.length < n) picked.push(q.shift());
  }
  return { matched: bySession.size, unreadable, picked };
}

const cell = (v) => String(v ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');

export function renderNotes(result, { roots, since, n, seed }) {
  const short = result.matched < n ? ' (fewer than n, all taken)' : '';
  const lines = [
    `Sampled from roots: ${roots.join(', ')}; since: ${since}; n: ${n}; seed: ${seed}; matched: ${result.matched}${short}; unreadable: ${result.unreadable ?? 0}.`,
    '',
    '| ' + NOTES_COLS.join(' | ') + ' |',
    '|' + NOTES_COLS.map(() => '---|').join(''),
  ];
  result.picked.forEach((s, i) => {
    lines.push(`| ${i + 1} | ${cell(s.sessionId)} | ${s.group} | ${s.bucket} | ${cell(s.file)} |  |  |  |  |  |`);
  });
  return lines.join('\n') + '\n';
}

const cut = (s, max) => (s.length > max ? s.slice(0, max) + '...' : s);
const oneLine = (s) => s.replace(/\s+/g, ' ').trim();
const USER_CUT = 600;
const ASSISTANT_CUT = 300;
const LAST_ASSISTANT_CUT = 600;

function toolLabels(item) {
  if (item.name === 'Skill') return [`Skill(${item.input?.skill ?? '?'})`];
  const out = [item.name];
  if (typeof item.input?.code === 'string') for (const m of item.input.code.matchAll(REPL_SKILL_RE)) out.push(`Skill(${m[1]})`);
  return out;
}

function toolLine(labels) {
  const counts = new Map();
  for (const l of labels) counts.set(l, (counts.get(l) ?? 0) + 1);
  return 'tools: ' + [...counts].map(([l, c]) => (c > 1 ? `${l} x${c}` : l)).join(', ');
}

// A turn starts at each human message and holds the assistant activity until
// the next one. Its phase is the phase active when it starts; a skill load
// inside it adds a "phase -> X" event. Records before the first human message
// only move the phase.
export async function turnsOf(recs) {
  const turns = [];
  let phase = 'classify';
  let cur = null;
  for await (const rec of recs) {
    const human = humanText(rec);
    if (human) {
      cur = { n: turns.length + 1, phase, events: [{ kind: 'user', text: human }] };
      turns.push(cur);
    } else if (cur && rec.type === 'assistant') {
      for (const item of contentItems(rec)) {
        if (item?.type === 'text' && typeof item.text === 'string' && item.text.trim()) {
          cur.events.push({ kind: 'assistant', text: item.text });
        } else if (item?.type === 'tool_use') {
          const last = cur.events[cur.events.length - 1];
          if (last.kind === 'tools') last.labels.push(...toolLabels(item));
          else cur.events.push({ kind: 'tools', labels: toolLabels(item) });
        }
      }
    }
    for (const s of skillLoads(rec)) {
      if (!PHASES[s] || PHASES[s] === phase) continue;
      phase = PHASES[s];
      if (cur) cur.events.push({ kind: 'phase', phase });
    }
  }
  return turns;
}

function renderTurn(t) {
  const lastText = t.events.findLastIndex((e) => e.kind === 'assistant');
  const lines = [`T${t.n} [${t.phase}]`];
  t.events.forEach((e, i) => {
    if (e.kind === 'user') lines.push('  user: ' + cut(oneLine(e.text), USER_CUT));
    else if (e.kind === 'assistant') lines.push('  assistant: ' + cut(oneLine(e.text), i === lastText ? LAST_ASSISTANT_CUT : ASSISTANT_CUT));
    else if (e.kind === 'tools') lines.push('  ' + toolLine(e.labels));
    else lines.push('  phase -> ' + e.phase);
  });
  return lines.join('\n');
}

export async function renderShow(file) {
  const turns = await turnsOf(readRecords(file));
  return { text: turns.map(renderTurn).join('\n\n') + '\n', turns: turns.length };
}

export async function phaseAtTurn(file, turn) {
  const n = Number(String(turn).trim().replace(/^t/i, ''));
  const t = (await turnsOf(readRecords(file))).find((x) => x.n === n);
  return t ? t.phase : null;
}

function splitRow(line) {
  const cells = [];
  let cur = '';
  const body = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '\\' && body[i + 1] === '|') { cur += '|'; i++; continue; }
    if (body[i] === '|') { cells.push(cur.trim()); cur = ''; continue; }
    cur += body[i];
  }
  cells.push(cur.trim());
  return cells;
}

export function parseNotes(md) {
  const lines = md.split('\n');
  const start = lines.findIndex((l) => /^\|\s*#\s*\|/.test(l.trim()));
  if (start < 0) return [];
  const cols = splitRow(lines[start]);
  const rows = [];
  for (const line of lines.slice(start + 2)) {
    if (!line.trim().startsWith('|')) break;
    const cells = splitRow(line);
    const r = {};
    cols.forEach((c, i) => { r[c === '#' ? 'index' : c] = cells[i] ?? ''; });
    rows.push(r);
  }
  return rows;
}

const verdict = (r) => String(r.acceptable ?? '').trim().toLowerCase().charAt(0);

export async function fillPhases(rows) {
  let unreadable = 0;
  for (const r of rows) {
    if (r.phase || !r.turn || !r.file) continue;
    try { r.phase = (await phaseAtTurn(r.file, r.turn)) ?? 'unknown'; } catch { r.phase = 'unknown'; unreadable++; }
  }
  return unreadable;
}

export async function buildReport(rows) {
  const unreadable = await fillPhases(rows);
  const bad = rows.filter((r) => verdict(r) === 'n');
  const counts = new Map();
  for (const r of bad) counts.set(r.mode || '(none)', (counts.get(r.mode || '(none)') ?? 0) + 1);
  const modes = [...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a) || (a < b ? -1 : 1));
  const phases = [...new Set(bad.map((r) => r.phase || '(none)'))]
    .sort((a, b) => (PHASE_ORDER.indexOf(a) + 1 || 99) - (PHASE_ORDER.indexOf(b) + 1 || 99) || (a < b ? -1 : 1));
  const out = [
    `Rows: ${rows.length}; not acceptable: ${bad.length}; unreadable transcripts: ${unreadable}`,
    '',
    '| mode | sessions |',
    '|---|---|',
    ...modes.map((m) => `| ${m} | ${counts.get(m)} |`),
    '',
    ...(modes.length ? [] : ['No not-acceptable rows yet.']),
    ...(modes.length ? ['| phase | ' + modes.join(' | ') + ' |'] : []),
    ...(modes.length ? ['|---|' + modes.map(() => '---|').join('')] : []),
    ...phases.map((p) => '| ' + p + ' | ' + modes.map((m) => bad.filter((r) => (r.phase || '(none)') === p && (r.mode || '(none)') === m).length).join(' | ') + ' |'),
  ];
  return out.join('\n') + '\n';
}

// Stop when 20 problematic sessions are noted, or at least 20 rows are filled and
// the last 10 added no mode seen before them; either way every problematic row
// needs a mode.
export function checkStop(rows) {
  const filled = rows.filter((r) => verdict(r) === 'y' || verdict(r) === 'n');
  const bad = filled.filter((r) => verdict(r) === 'n');
  const missing = bad.find((r) => !r.mode);
  if (missing) return { ok: false, reason: `row ${missing.index} is not acceptable but has no mode` };
  if (bad.length >= 20) return { ok: true, reason: `${bad.length} not-acceptable rows` };
  if (filled.length < 20) return { ok: false, reason: `only ${filled.length} filled rows and ${bad.length} not acceptable: need at least 20 filled rows or 20 not-acceptable rows` };
  const seen = new Set(filled.slice(0, -10).map((r) => r.mode).filter(Boolean));
  const fresh = filled.slice(-10).map((r) => r.mode).filter((m) => m && !seen.has(m));
  if (fresh.length) return { ok: false, reason: `the last 10 filled rows added a new mode: ${[...new Set(fresh)].join(', ')}` };
  return { ok: true, reason: 'the last 10 filled rows added no new mode' };
}
