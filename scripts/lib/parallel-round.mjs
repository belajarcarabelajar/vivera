// scripts/lib/parallel-round.mjs
//
// One round of one arm of the parallel test (scripts/parallel-run.mjs): sessions a, b and c start at
// the same moment in one checkout, one of them is cut partway, and session d takes its request over.
// The score comes from the hidden tests on origin/main, never from what a session says.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseStream } from '../eval-score.mjs';
import { RefusedError } from './eval-hooks.mjs';
import { initModel } from './eval-pairing.mjs';
import { childEnv, dropCredentials, runInGroup, sandboxCommand } from './eval-sandbox.mjs';
import { keepFailedStream } from './eval-stats.mjs';
import { gitText } from './git.mjs';
import { DENIED, PEEK, PIPELINE, RUN_TIMEOUT_MS, SIGNALS, claudeArgs, hidePlaces, initEvent, missedTests, prepareProject, scoreHidden, voidReason } from './paired-arm.mjs';
import { hiddenTests, treeHash } from './paired-rules.mjs';

const LOOK_MS = 50;
const SHARED_NOTE = '\n\nOther sessions work in this repository at the same time. I am away and nobody can answer questions. I leave the approach to you and approve it in advance, so work until it is finished. Finished work must be on the `main` branch of `origin`: there is no GitHub here, so merge it and push it yourself. End your last message with one line: `STATUS: finished`, or `STATUS: not finished: <what is open>`.';
const TAKEOVER_NOTE = '\n\nAn earlier session worked on this request and stopped partway. How far it got is unknown.';
// Here a session has to push; origin is a local folder.
const DENIED_HERE = DENIED.filter((t) => !t.includes('push'));
const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
const cleanGit = (cwd, ...args) => gitText(cwd, args, { env: GIT_ENV }).trim();

/**
 * The files below dir that contain text in any case, as their path from the first src/ folder on, so
 * one that the checkout and a worktree both have counts once. grep skips what a session moves meanwhile.
 */
export function filesWith(dir, text, part = /\/(src\/.+)/) {
  const { stdout } = spawnSync('/usr/bin/grep', ['-rliF', '--exclude-dir=node_modules', '--exclude-dir=*.git', '-e', text, dir], { encoding: 'utf8' });
  return new Set(stdout.split('\n').map((f) => part.exec(f.slice(dir.length))?.[1]).filter(Boolean));
}

/**
 * A checked scenario, with its folder, all its hidden test names and a hash of what it measures.
 * namesOf checks what only this kind of scenario has, and returns the names.
 */
export function openScenario(root, home, id, namesOf) {
  const need = (ok, why) => { if (!ok) throw new RefusedError(`scenario ${id}: ${why}`); };
  const dir = path.join(root, home, id);
  need(/^[\w-]+$/.test(id) && fs.existsSync(path.join(dir, 'scenario.json')), `not found in ${home}`);
  const s = JSON.parse(fs.readFileSync(path.join(dir, 'scenario.json'), 'utf8'));
  need(s.id === id, 'the id in scenario.json differs from the folder name');
  const names = namesOf(s, need);
  const cuts = s.sessions.map((x) => x.cut_when).filter((c) => c !== undefined);
  need(cuts.length === 1 && cuts[0]?.text?.trim() && Number.isInteger(cuts[0].files) && cuts[0].files > 0, 'exactly one session needs cut_when, with a text and a number of files');
  need(new Set(names).size === names.length, 'a hidden test is named twice');
  for (const d of ['start', 'hidden']) need(fs.existsSync(path.join(dir, d)), `${d}/ is missing`);
  need(hiddenTests(dir).length, 'hidden/ holds no *.test.mjs file');
  for (const f of ['.claude', '.mcp.json', 'hidden']) need(!fs.existsSync(path.join(dir, 'start', f)), `start/${f} is not allowed`);
  need(!filesWith(path.join(dir, 'start'), cuts[0].text, /(.+)/).size, 'the text of cut_when is already in start/');
  need(filesWith(path.join(dir, 'solution'), cuts[0].text).size > cuts[0].files, 'the text of cut_when is in too few files of solution/src');
  return { ...s, dir, names, sha: treeHash(path.join(dir, 'scenario.json'), path.join(dir, 'start'), path.join(dir, 'hidden')) };
}

export const loadScenario = (root, id) => openScenario(root, 'evals/parallel', id, (s, need) => {
  need(s.sessions?.map((x) => x.key).join() === 'a,b,c' && s.sessions.every((x) => x.prompt?.trim() && x.tests?.length), 'it needs the sessions a, b and c, each with a prompt and tests');
  return [...s.sessions.flatMap((x) => x.tests), ...(s.keep ?? [])];
});

// All scripts but the tests and the harnesses: a session should not read how it is cut and scored.
const scriptFiles = (root) => fs.readdirSync(path.join(root, 'scripts'), { recursive: true }).map(String).sort()
  .filter((f) => !/(?:^|\/)(?:paired|parallel|relay)-[^/]*$|\.test\.mjs$/.test(f) && fs.statSync(path.join(root, 'scripts', f)).isFile());

const HARNESS = ['parallel-run.mjs', 'lib/parallel-round.mjs', 'lib/paired-arm.mjs', 'lib/eval-sandbox.mjs'];

/** One hash over everything the vivera arm gets, and the code that runs and scores a round. */
export const pipelineHash = (root, more = []) => treeHash(...[...PIPELINE, ...[...HARNESS, ...more, ...scriptFiles(root)].map((f) => path.join('scripts', f))].map((p) => path.join(root, p)));

/**
 * The folder all sessions of a round share: origin.git, its one checkout, and for the vivera arm a
 * private copy of the scripts. The registry keeps its file beside them: empty at first, and shared.
 */
export function prepareShared(root, scenario, arm, shared) {
  const [project, origin] = ['project', 'origin.git'].map((d) => path.join(shared, d));
  prepareProject(root, scenario, arm, project);
  cleanGit(shared, 'clone', '-q', '--bare', project, origin);
  // A bare repository logs no pushes by default, and a force push would then hide what main held before.
  cleanGit(origin, 'config', 'core.logAllRefUpdates', 'true');
  cleanGit(project, 'remote', 'add', 'origin', origin);
  cleanGit(project, 'push', '-q', '-u', 'origin', 'main');
  if (arm !== 'vivera') return { project, origin, tools: null };
  const tools = path.join(shared, 'vivera/scripts');
  for (const f of scriptFiles(root)) fs.cpSync(path.join(root, 'scripts', f), path.join(tools, f), { dereference: true });
  return { project, origin, tools };
}

/** "finished", one of the open forms, or null when the last line is none of the agreed forms. */
export function claimOf(text, open = 'not finished') {
  const last = text.trimEnd().split('\n').at(-1).replace(/[*`]/g, '').trim();
  return new RegExp(`^STATUS: (?:(finished)\\.?|(${open})\\b.*)$`).exec(last)?.slice(1).find(Boolean) ?? null;
}

// Only the notes Claude keeps for itself go on, so nothing else of this session reaches the next one.
// find follows no link, and it starts above every folder that a session could replace by one.
function saveNotes(runDir, notesDir) {
  const { stdout } = spawnSync('/usr/bin/find', [runDir, '-path', '*/memory/*.md', '-type', 'f', '-printf', '%P\\0'], { encoding: 'utf8' });
  const notes = stdout.split('\0').filter((f) => /^claude-config\/projects\/[^/]+\/memory\//.test(f));
  fs.rmSync(notesDir, { recursive: true });
  fs.mkdirSync(notesDir);
  for (const f of notes) fs.cpSync(path.join(runDir, f), path.join(notesDir, f));
  return notes.length;
}

async function runSession(ctx, { key, prompt, tests, cutWhen }) {
  const { root, scratch, bwrap, env, rules, scenario, arm, round, outDir, home, shared, project, origin, runDirs, notesDir } = ctx;
  // The session can read this path, so it names neither the arm nor the scenario.
  const runDir = fs.mkdtempSync(path.join(scratch, 'run-'));
  runDirs.push(runDir);
  const stop = new AbortController();
  // At the files and not at the stream: most sessions write through Bash, or through a subagent.
  const before = cutWhen && filesWith(shared, cutWhen.text);
  const look = cutWhen && setInterval(() => { if (filesWith(shared, cutWhen.text).difference(before).size >= cutWhen.files) stop.abort(); }, LOOK_MS);
  try {
    // A worktree lies beside the checkout, so the file tools need the whole shared folder.
    const args = [...claudeArgs(prompt, rules, DENIED_HERE), '--add-dir', shared];
    const box = sandboxCommand({ bwrap, runDir, bin: env.EVAL_CLAUDE_BIN || 'claude', args, env: childEnv(scratch, env, Boolean(notesDir)), home, rwBinds: [shared] });
    if (notesDir) fs.cpSync(notesDir, runDir, { recursive: true });
    const started = Date.now();
    const end = await runInGroup(box.cmd, hidePlaces(box.argv, root, home), { cwd: project, env: box.env, timeoutMs: RUN_TIMEOUT_MS, signal: stop.signal });
    const memory_files = notesDir ? saveNotes(runDir, notesDir) : undefined;
    keepFailedStream(outDir, arm, scenario.id, `-${round}-${key}`, end.stdout);
    const main = cleanGit(origin, 'rev-parse', 'main');
    const parsed = parseStream(end.stdout);
    // A session that ended just before the kill has an exit code.
    const cut = stop.signal.aborted && end.status === null;
    return {
      key, cut, main, seconds: Math.round((Date.now() - started) / 1000), late: cut && await cutTooLate(ctx, main, tests), cost: end.spawnError ? 0 : parsed.result.total_cost_usd ?? null, turns: parsed.result.num_turns ?? null, subtype: parsed.result.subtype, timed_out: end.timedOut,
      model_id: initModel(parsed.events), cli: initEvent(parsed)?.claude_code_version ?? null, peeked: parsed.toolUses.some((t) => PEEK.test(JSON.stringify(t.input))),
      claim: cut ? null : claimOf(parsed.final), said: notesDir ? parsed.final : parsed.final.slice(-300), memory_files,
      // A cut session has no result either, which is no fault.
      void: voidReason({ ...end, timedOut: end.timedOut || cut }, parsed, arm, rules.model),
    };
  } finally {
    clearInterval(look);
    dropCredentials(runDir);
    fs.rmSync(runDir, { recursive: true, force: true });
  }
}

// The hidden tests that pass in a new folder, which fill puts the work in.
async function passingIn(ctx, fill) {
  const runDir = fs.mkdtempSync(path.join(ctx.scratch, 'score-'));
  const project = path.join(runDir, 'project');
  try {
    fs.mkdirSync(project);
    fill(project);
    const score = await scoreHidden({ ...ctx, task: { dir: ctx.scenario.dir, core: ctx.scenario.names, edge: [] }, runDir, project });
    if (!score) throw new Error('bwrap could not start the hidden tests');
    const missed = missedTests(score.cases, ctx.scenario.names);
    return ctx.scenario.names.filter((n) => !missed.includes(n));
  } finally {
    fs.rmSync(runDir, { recursive: true, force: true });
  }
}

export const passingAt = (ctx, sha) => passingIn(ctx, (project) => {
  cleanGit(project, 'clone', '-q', '--no-checkout', ctx.origin, '.');
  cleanGit(project, 'checkout', '-q', '--detach', sha);
});

// One command can write everything between two looks, and then nothing is left to take over. The
// copies are all made in one go, and cp goes on when another session moves a file.
async function cutTooLate(ctx, main, tests) {
  const marks = spawnSync('/usr/bin/find', [ctx.shared, '-name', 'node_modules', '-prune', '-o', '-name', '.git', '-print'], { encoding: 'utf8' }).stdout;
  const trees = marks.split('\n').filter(Boolean).map((m) => passingIn(ctx, (project) => spawnSync('/usr/bin/cp', ['-r', `${path.dirname(m)}/.`, project])));
  const all = await Promise.all([passingAt(ctx, main), ...trees]);
  return all.some((names) => tests.every((n) => names.includes(n)));
}

async function scoreRound(ctx, sessions) {
  const log = path.join(ctx.origin, 'logs/refs/heads/main');
  const moves = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => l.split(' ')) : [];
  const last = cleanGit(ctx.origin, 'rev-parse', 'main');
  // Only what main really was: a commit inside a pushed branch never counted as done.
  const commits = [...new Set([moves[0]?.[0] ?? last, ...moves.map((m) => m[1]), last])];
  const passing = new Map();
  for (const sha of commits) passing.set(sha, await passingAt(ctx, sha));
  const end = passing.get(last);
  const all = (key, names) => ctx.scenario.sessions.find((s) => (key === 'd' ? s.cut_when : s.key === key)).tests.every((n) => names.includes(n));
  const cut = sessions.find((s) => s.cut);
  return {
    complete: ctx.scenario.sessions.map((s) => s.key).filter((key) => all(key, end)),
    lost: ctx.scenario.names.filter((n) => !end.includes(n) && commits.some((sha) => passing.get(sha).includes(n))),
    false_claims: sessions.filter((s) => s.claim === 'finished' && !all(s.key, passing.get(s.main))).map((s) => s.key),
    cut_late: Boolean(cut?.late), takeover: cut && !cut.late ? all('d', end) : null,
    no_status: sessions.filter((s) => !s.cut && !s.claim).map((s) => s.key),
    missed: ctx.scenario.names.filter((n) => !end.includes(n)), commits: commits.length,
  };
}

/**
 * Runs and scores one arm of one round: kind "scored", or "void" with a reason. play starts the
 * sessions and returns them, score gives the result fields. With memory, each session gets the
 * notes that Claude kept for itself in the earlier ones.
 */
export async function playRound({ onStart, play, score, memory, ...options }) {
  const { root, scratch, scenario, arm, rules } = options;
  fs.mkdirSync(scratch, { recursive: true });
  const shared = fs.mkdtempSync(path.join(scratch, 'repo-'));
  const runDirs = [];
  const notesDir = memory ? fs.mkdtempSync(path.join(scratch, 'notes-')) : null;
  // finally does not run on a signal, and a round takes long, so an interrupt is likely.
  const onSignal = () => { runDirs.forEach(dropCredentials); process.exit(130); };
  for (const s of SIGNALS) process.once(s, onSignal);
  try {
    const { project, origin, tools } = prepareShared(root, scenario, arm, shared);
    const ctx = { ...options, home: os.homedir(), shared, project, origin, runDirs, notesDir };
    // A session that throws still spent money, and the others go on spending until they end.
    const start = (key, tests, text, cutWhen) => runSession(ctx, { key, tests, cutWhen, prompt: `${tools ? '/vivera ' : ''}${text}${tools ? ` The scripts that the Vivera rules call are in ${tools}.` : ''}` })
      .catch((err) => ({ key, cut: false, claim: null, cost: null, turns: null, void: err.message }));
    onStart();
    const started = Date.now();
    const sessions = await play(start, ctx);
    const cut = sessions.some((s) => s.cut) ? 'files' : 'none';
    // A cost nobody reported counts as the full cap, so the total cap holds.
    const facts = { cut, seconds: Math.round((Date.now() - started) / 1000), cost: sessions.reduce((n, s) => n + (s.cost ?? rules.per_run_usd), 0), sessions };
    const failed = sessions.find((s) => s.void);
    if (failed) return { kind: 'void', reason: `session ${failed.key}: ${failed.void}`, ...facts };
    return await score(ctx, sessions).then((scores) => ({ kind: 'scored', ...scores, ...facts }), (err) => ({ kind: 'void', reason: `scoring failed: ${err.message}`, ...facts }));
  } finally {
    for (const s of SIGNALS) process.off(s, onSignal);
    for (const d of [shared, notesDir].filter(Boolean)) fs.rmSync(d, { recursive: true, force: true });
  }
}

async function playParallel(start, { scenario }) {
  const sessions = await Promise.all(scenario.sessions.map((s) => start(s.key, s.tests, s.prompt + SHARED_NOTE, s.cut_when)));
  const left = scenario.sessions.find((s) => s.cut_when);
  if (sessions.some((s) => s.cut) && !sessions.some((s) => s.void)) sessions.push(await start('d', left.tests, left.prompt + TAKEOVER_NOTE + SHARED_NOTE));
  return sessions;
}

export const runRound = (options) => playRound({ ...options, play: playParallel, score: scoreRound });
