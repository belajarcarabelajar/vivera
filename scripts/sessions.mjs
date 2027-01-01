#!/usr/bin/env bun
// scripts/sessions.mjs: the unfinished sessions of every repository, what waits on you first.
//
//   bun scripts/sessions.mjs [name] [--all] [--lang en|id] [--registry <file>] [--transcripts <dir>]
//
// Reads only: the PR registry, each plan (main checkout, session worktree, or session
// branch), the last commit of each open session, and recent Claude Code transcripts.
// Exit codes: 0 list printed, 1 no plan matches the name, 2 usage error.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { planWrites } from '../.claude/hooks/require-progress-meter.mjs';
import { splitFrontmatter } from './lib/plan-issue-render.mjs';
import { planFileOf } from './lib/registry-plan-file.mjs';
import { buildRows, LANGS, readSignals, renderDetail, renderList } from './lib/session-list.mjs';
import { DEFAULT_REGISTRY, loadRegistry } from './pr-registry.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
// A question older than this is found through its quiet plan instead; reading every old transcript would take minutes.
const TRANSCRIPT_MS = 3 * 24 * 60 * 60 * 1000;
// A transcript can pass 700 MB. Its last question sits at the end; only a waiting one is read further back for its plan.
const TAIL_BYTES = 2 * 1024 * 1024;
const WAITING_TAIL_BYTES = 64 * 1024 * 1024;
const ENDED = new Set(['merged', 'closed']);

function usage(msg) {
  console.error(`${msg}\nusage: bun scripts/sessions.mjs [name] [--all] [--lang ${LANGS.join('|')}] [--registry <file>] [--transcripts <dir>]`);
  process.exit(2);
}

function parse(argv) {
  const out = { lang: 'en', registry: DEFAULT_REGISTRY, transcripts: path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects'), name: null };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i].replace(/^--/, '');
    if (argv[i] === '--all') out.all = true;
    else if (argv[i].startsWith('--')) {
      if (!['lang', 'registry', 'transcripts'].includes(key) || argv[i + 1] === undefined) usage(`unknown option or missing value: ${argv[i]}`);
      out[key] = argv[++i];
    } else if (out.name) usage('one name at a time');
    else out.name = argv[i];
  }
  if (!LANGS.includes(out.lang)) usage(`unknown language: ${out.lang}`);
  return out;
}

const git = (cwd, args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 10000 });
  return r.status === 0 ? r.stdout : null;
};
const mtime = (file) => fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0;
const read = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};
function readTail(file, bytes) {
  const fd = fs.openSync(file, 'r');
  try {
    const { size } = fs.fstatSync(fd);
    const buf = Buffer.alloc(Math.min(size, bytes));
    fs.readSync(fd, buf, 0, buf.length, size - buf.length);
    return buf.toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}
const statusOf = (text) => /^status[ \t]*:[ \t]*["']?([^"'#\n]*)/m.exec(splitFrontmatter(text).frontmatter ?? '')?.[1].trim() ?? '';

// The main checkout first, then where an open session may hold the only copy: its worktree, then its branch.
function readPlan(list) {
  const tries = [...list].reverse();
  for (const s of tries) {
    const text = read(planFileOf(s, ROOT));
    if (text !== null) return { text, status: statusOf(text) };
  }
  for (const s of tries.filter((x) => !ENDED.has(x.state))) {
    const rel = path.relative(s.plan_repo ?? s.repo ?? ROOT, planFileOf(s, ROOT));
    const text = read(path.join(s.worktree, rel)) ?? git(s.repo ?? ROOT, ['show', `${s.branch}:${rel}`]);
    if (text !== null) return { text, status: statusOf(text) };
  }
  return null;
}

function transcripts(dir, now) {
  const found = [];
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    for (const f of fs.readdirSync(path.join(dir, d.name))) {
      const file = path.join(dir, d.name, f);
      if (f.endsWith('.jsonl') && now - mtime(file) < TRANSCRIPT_MS) found.push(file);
    }
  }
  return found;
}

function main(argv) {
  const opts = parse(argv);
  const now = Date.now();
  const { sessions } = loadRegistry(opts.registry);
  const waiting = new Set();
  const seen = new Map();
  for (const file of fs.existsSync(opts.transcripts) ? transcripts(opts.transcripts, now) : []) {
    let s = readSignals(readTail(file, TAIL_BYTES), { planWrites });
    if (s.waiting && !s.plan) s = readSignals(readTail(file, WAITING_TAIL_BYTES), { planWrites });
    if (!s.plan) continue;
    if (s.waiting) waiting.add(s.plan);
    seen.set(s.plan, Math.max(seen.get(s.plan) ?? 0, mtime(file)));
  }
  const lastActive = (plan, list) => Math.max(seen.get(plan) ?? 0, ...list.map((s) => {
    const commit = ENDED.has(s.state) ? 0 : Number(git(s.repo ?? ROOT, ['log', '-1', '--format=%ct', s.branch, '--']) ?? 0) * 1000;
    // closed_at is left out: closing an old record is bookkeeping, not work on the plan.
    return Math.max(Date.parse(s.merged_at ?? s.claimed_at) || 0, commit, mtime(planFileOf(s, ROOT)));
  }));
  const rows = buildRows({ sessions, readPlan, lastActive, waiting, now });
  if (!opts.name) {
    console.log(renderList(rows, { lang: opts.lang, now, showOld: opts.all }));
    return 0;
  }
  const hits = rows.filter((r) => r.plan.includes(opts.name) || r.sessions.some((s) => s.session.includes(opts.name)));
  if (!hits.length) {
    console.error(`no unfinished plan matches "${opts.name}"`);
    return 1;
  }
  console.log(hits.map((r) => renderDetail(r, { lang: opts.lang, now })).join('\n\n'));
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
