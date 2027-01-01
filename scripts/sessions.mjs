#!/usr/bin/env bun
// scripts/sessions.mjs: the unfinished sessions of every repository, what waits on you first.
//
//   bun scripts/sessions.mjs [name] [--all] [--lang en|id] [--registry <file>] [--transcripts <dir>]
//
// Reads only: the PR registry, each plan (main checkout, session worktree, or session
// branch), the last commit of each open session, and recent Claude Code transcripts.
// Exit codes: 0 list printed, 1 no plan matches the name, 2 usage error.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { planWrites } from '../.claude/hooks/require-progress-meter.mjs';
import { splitFrontmatter } from './lib/plan-issue-render.mjs';
import { planFileOf } from './lib/registry-plan-file.mjs';
import { bestCopy, buildRows, ENDED, LANGS, readSignals, renderDetail, renderList } from './lib/session-list.mjs';
import { DEFAULT_REGISTRY, loadRegistry } from './pr-registry.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
// A question older than this is found through its quiet plan instead; reading every old transcript would take minutes.
const TRANSCRIPT_MS = 3 * 24 * 60 * 60 * 1000;
// A transcript can pass 700 MB. Its last question sits at the end; it is read further back only when that part names no plan.
const TAIL_BYTES = 2 * 1024 * 1024;
const PLAN_TAIL_BYTES = 32 * 1024 * 1024;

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

// Without the option a plain `git status` rewrites the index.
const git = (cwd, args) => {
  const r = spawnSync('git', ['--no-optional-locks', ...args], { cwd, encoding: 'utf8', timeout: 10000 });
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
    return buf;
  } finally {
    fs.closeSync(fd);
  }
}
// Only the lines that can name a plan: decoding all 32 MB of every large transcript took most of the run.
function planLines(buf) {
  const lines = new Map();
  for (const word of ['code-plan/plans', 'pr-registry']) {
    for (let at = buf.indexOf(word); at >= 0; ) {
      const end = buf.indexOf('\n', at);
      const start = buf.lastIndexOf('\n', at) + 1;
      lines.set(start, buf.toString('utf8', start, end < 0 ? buf.length : end));
      at = end < 0 ? -1 : buf.indexOf(word, end);
    }
  }
  return [...lines].sort(([a], [b]) => a - b).map(([, line]) => line).join('\n');
}
const statusOf = (text) => /^status[ \t]*:[ \t]*["']?([^"'#\n]*)/m.exec(splitFrontmatter(text).frontmatter ?? '')?.[1].trim() ?? '';

// The plan files origin/<base> holds with their hashes, one git call per repository. The last fetched state: nothing is fetched here.
const onOrigin = new Map();
const blobHash = (text) => createHash('sha1').update(`blob ${Buffer.byteLength(text)}\0`).update(text).digest('hex');
function originHash(repo, ref, rel) {
  const key = `${repo} ${ref}`;
  if (!onOrigin.has(key)) {
    const tree = (git(repo, ['ls-tree', '-r', ref, '--', 'docs/code-plan/plans/']) ?? '').split('\n');
    onOrigin.set(key, new Map(tree.map((line) => [line.split('\t')[1], line.split(/\s/)[2]])));
  }
  return onOrigin.get(key).get(rel);
}

// Every copy of the plan: the main checkout, origin, and where an open session may hold a newer one
// (its worktree, or its branch when the worktree is gone). bestCopy picks.
function readPlan(list) {
  const copies = [];
  const add = (text) => text !== null && copies.push({ text, status: statusOf(text) });
  for (const s of list) {
    const repo = s.plan_repo ?? s.repo ?? ROOT;
    const file = planFileOf(s, ROOT);
    const rel = path.relative(repo, file);
    const ref = `origin/${s.base ?? 'main'}`;
    const local = read(file);
    add(local);
    const hash = originHash(repo, ref, rel);
    if (hash && (local === null || blobHash(local) !== hash)) add(git(repo, ['show', `${ref}:${rel}`]));
    if (!ENDED.has(s.state)) add(read(path.join(s.worktree, rel)) ?? git(s.repo ?? ROOT, ['show', `${s.branch}:${rel}`]));
  }
  return bestCopy(copies);
}

// When a person or agent last changed the plan. A pull rewrites the file's mtime, so a clean tracked file counts by its commit.
function planChanged(file) {
  const dir = path.dirname(file);
  if (!fs.existsSync(file)) return 0;
  const commit = Number(git(dir, ['log', '-1', '--format=%ct', '--', file]) ?? 0) * 1000;
  return commit && git(dir, ['status', '--porcelain', '--', file]) === '' ? commit : mtime(file);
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

// The folder a session was opened in, which a resume needs: the transcript folder is that path with every sign as a hyphen.
function openedIn(file, cwd) {
  const name = path.basename(path.dirname(file));
  for (let dir = cwd ?? '/'; dir !== path.dirname(dir); dir = path.dirname(dir)) if (dir.replace(/[^a-z0-9]/gi, '-') === name) return dir;
  return null;
}

function main(argv) {
  const opts = parse(argv);
  const now = Date.now();
  const { sessions } = loadRegistry(opts.registry);
  const waiting = new Set();
  const asks = [];
  let lost = 0;
  const seen = new Map();
  const known = new Set(sessions.map((s) => s.plan));
  for (const file of fs.existsSync(opts.transcripts) ? transcripts(opts.transcripts, now) : []) {
    const s = readSignals(readTail(file, TAIL_BYTES).toString('utf8'), { planWrites, known });
    if (!s.plan && fs.statSync(file).size > TAIL_BYTES) s.plan = readSignals(planLines(readTail(file, PLAN_TAIL_BYTES)), { planWrites, planOnly: true, known }).plan;
    if (s.waiting) {
      const dir = openedIn(file, s.cwd);
      asks.push({ plan: s.plan, id: path.basename(file, '.jsonl'), dir, where: path.basename(dir ?? s.cwd ?? path.dirname(file)), last: mtime(file) });
    }
    if (!s.plan) continue;
    if (s.waiting) waiting.add(s.plan);
    seen.set(s.plan, Math.max(seen.get(s.plan) ?? 0, mtime(file)));
  }
  const lastActive = (plan, list) => Math.max(seen.get(plan) ?? 0, ...list.map((s) => {
    const commit = ENDED.has(s.state) ? 0 : Number(git(s.repo ?? ROOT, ['log', '-1', '--format=%ct', s.branch, '--']) ?? 0) * 1000;
    // closed_at is left out: closing an old record is bookkeeping, not work on the plan.
    return Math.max(Date.parse(s.merged_at ?? s.claimed_at) || 0, commit, planChanged(planFileOf(s, ROOT)));
  }));
  const rows = buildRows({ sessions, readPlan, lastActive, waiting, asks, onLost: () => lost++, now });
  if (!opts.name) {
    console.log(renderList(rows, { lang: opts.lang, now, showOld: opts.all, lost }));
    return 0;
  }
  const hits = rows.filter((r) => r.plan.includes(opts.name) || r.id?.includes(opts.name) || r.sessions.some((s) => s.session.includes(opts.name)));
  if (!hits.length) {
    console.error(`no unfinished plan matches "${opts.name}"`);
    return 1;
  }
  console.log(hits.map((r) => renderDetail(r, { lang: opts.lang, now })).join('\n\n'));
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
