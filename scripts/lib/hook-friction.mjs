// scripts/lib/hook-friction.mjs
//
// Reads the parsed JSONL records of one Claude Code transcript, in file order,
// and counts hook friction for session-metrics: PreToolUse hook blocks per hook
// (with the same call made again and, for graphify-search-nudge, a graph query
// made after) and Stop-hook bounces per kind. Counts only: record text is read
// here and never kept or returned; a blocked call is remembered as a digest.
// result() also lists its events by id only (a block by its tool_use_id, a
// bounce by its record uuid), so a merge counts a resumed or copied transcript's
// repeated events once, like the message-id dedupe of session-metrics.

import { createHash } from 'node:crypto';

const NUDGE = 'graphify-search-nudge';
// "PreToolUse:Bash hook error: [...]" or "Permission denied for Bash: PreToolUse:Bash hook error: [...]".
const BLOCK = /^(?:Permission denied for [\w.-]+: )?\w+:[\w.-]+ hook error: \[([^\]]*)\]/;
const SCRIPT = /[^\s"'\[\]]+\.(?:mjs|py|ts|js|sh)(?=["'\s]|$)/g;
const NAME = /^[\w.-]{1,64}$/;
const GRAPH_INPUT = /graphify (?:query|path|explain)/;

const digest = (name, input) => createHash('sha256').update(name + '\0' + JSON.stringify(input ?? null)).digest('hex');

// The first script is the hook; a later script-like token is one of its arguments.
function hookName(list) {
  const first = list.match(SCRIPT)?.[0];
  const base = first ? first.slice(first.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '') : '';
  return NAME.test(base) ? base : 'unknown-hook';
}

function resultText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n');
}

function stopKind(text) {
  if (/progress meter/i.test(text)) return 'require-progress-meter';
  if (/exit code/i.test(text)) return 'require-exit-code';
  return 'other';
}

// Rows per hook and per kind from event lists. With a seen map (id -> the kept
// event's flags), a repeated id adds no block or bounce, only a follow-up flag the
// kept event lacked: in a resume the follow-up lives in the later copy alone.
function tally(events, seen = null) {
  const hookBlocks = Object.create(null);
  const stopHookBounces = Object.create(null);
  const known = (id) => (seen && id !== null && id !== undefined ? id : null);
  for (const e of events.blocks) {
    const id = known(e.id);
    const kept = id === null ? null : seen.get(`b:${id}`);
    const row = hookBlocks[e.hook] ??= e.hook === NUDGE
      ? { blocks: 0, sameCallAgain: 0, graphQueryAfter: 0 }
      : { blocks: 0, sameCallAgain: 0 };
    if (kept) {
      if (e.again && !kept.again) { kept.again = true; row.sameCallAgain++; }
      if (e.graph && !kept.graph) { kept.graph = true; row.graphQueryAfter++; }
      continue;
    }
    if (id !== null) seen.set(`b:${id}`, { again: e.again, graph: e.graph });
    row.blocks++;
    if (e.again) row.sameCallAgain++;
    if (e.graph) row.graphQueryAfter++;
  }
  for (const e of events.bounces) {
    const id = known(e.id);
    if (id !== null && seen.has(`s:${id}`)) continue;
    if (id !== null) seen.set(`s:${id}`, true);
    (stopHookBounces[e.kind] ??= { bounces: 0 }).bounces++;
  }
  return { hookBlocks, stopHookBounces };
}

export function createHookFriction() {
  const blocks = []; // { id, hook, again, graph } per block, in file order
  const bounces = []; // { id, kind } per bounce
  const calls = new Map(); // tool_use id -> digest of name and input
  const blocked = new Set(); // tool_use ids already counted as blocks
  let open = []; // blocks still waiting for a same call again or a graph query

  function onToolUse(use) {
    if (typeof use.id !== 'string' || calls.has(use.id)) return;
    const name = typeof use.name === 'string' ? use.name : '';
    const key = digest(name, use.input);
    calls.set(use.id, key);
    if (!open.length) return;
    const graph = name.includes('query_graph') || GRAPH_INPUT.test(JSON.stringify(use.input ?? null));
    for (const b of open) {
      if (b.key !== null && !b.ev.again && b.key === key) b.ev.again = true;
      if (b.wantGraph && !b.ev.graph && graph) b.ev.graph = true;
    }
    open = open.filter((b) => (b.key !== null && !b.ev.again) || (b.wantGraph && !b.ev.graph));
  }

  function onToolResult(res) {
    if (res.is_error !== true) return;
    const m = BLOCK.exec(resultText(res.content));
    if (!m) return;
    const id = typeof res.tool_use_id === 'string' ? res.tool_use_id : null;
    if (id !== null) {
      if (blocked.has(id)) return;
      blocked.add(id);
    }
    const hook = hookName(m[1]);
    const ev = { id, hook, again: false, graph: false };
    blocks.push(ev);
    const key = id !== null && calls.has(id) ? calls.get(id) : null;
    open.push({ ev, key, wantGraph: hook === NUDGE });
  }

  function push(record) {
    const content = record?.message?.content;
    if (record?.type === 'assistant' && Array.isArray(content)) {
      for (const block of content) if (block?.type === 'tool_use') onToolUse(block);
    } else if (record?.type === 'user') {
      const text = resultText(content);
      if (text.startsWith('Stop hook feedback:')) {
        bounces.push({ id: typeof record.uuid === 'string' ? record.uuid : null, kind: stopKind(text) });
      }
      if (Array.isArray(content)) for (const block of content) if (block?.type === 'tool_result') onToolResult(block);
    }
  }

  function result() {
    const events = { blocks: blocks.map((e) => ({ ...e })), bounces: bounces.map((e) => ({ ...e })) };
    return { ...tally(events), events };
  }

  return { push, result };
}

function mergeSide(perResult, side, hasHit) {
  const out = Object.create(null);
  for (const r of perResult) {
    for (const [k, v] of Object.entries(r[side] ?? {})) {
      const row = out[k] ??= { ...Object.fromEntries(Object.keys(v).map((f) => [f, 0])), agents: 0 };
      for (const [f, n] of Object.entries(v)) row[f] = (row[f] ?? 0) + n;
      if (hasHit(v)) row.agents++;
    }
  }
  return out;
}

// Rows ordered by one count field, highest first, ties by name in code point order.
const byFieldThenName = (obj, field) => {
  const out = Object.create(null);
  for (const [k, v] of Object.entries(obj).sort(([a, x], [b, y]) => y[field] - x[field] || (a < b ? -1 : a > b ? 1 : 0))) out[k] = v;
  return out;
};

// Results in dedupe order: an event id seen in an earlier result adds no block or
// bounce, and a result counts as an agent only for rows its unseen events fill. A
// result with no events list, or an event with no id, is never deduped.
export function mergeHookFriction(results) {
  const seen = new Map();
  const perResult = results.map((r) => (r?.events ? tally(r.events, seen) : { hookBlocks: r?.hookBlocks, stopHookBounces: r?.stopHookBounces }));
  return {
    hookBlocks: byFieldThenName(mergeSide(perResult, 'hookBlocks', (v) => v.blocks > 0), 'blocks'),
    stopHookBounces: byFieldThenName(mergeSide(perResult, 'stopHookBounces', (v) => v.bounces > 0), 'bounces'),
  };
}

// Text lines for session-metrics, in the shape of its other blocks.
export function renderHookFriction(hookBlocks, stopHookBounces, width) {
  const block = (title, obj, row) => {
    const keys = Object.keys(obj);
    return ['', title, ...(keys.length ? keys.map((k) => `  ${k.padEnd(width - 2)}  ${row(obj[k])}`) : ['  (none)'])];
  };
  return [
    ...block('hook blocks by hook', hookBlocks, (r) => `${r.blocks} blocks, ${r.agents} agents, ${r.sameCallAgain} same call again`
      + ('graphQueryAfter' in r ? `, ${r.graphQueryAfter} graph query after` : '')),
    ...block('Stop-hook bounces by kind', stopHookBounces, (r) => `${r.bounces} bounces, ${r.agents} agents`),
  ];
}
