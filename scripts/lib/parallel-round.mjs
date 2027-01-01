// scripts/lib/parallel-round.mjs
//
// One round of one arm of the parallel test (scripts/parallel-run.mjs): sessions a, b and c start at
// the same moment in one checkout, one of them is cut partway, and session d takes its request over.
// The score comes from the hidden tests on origin/main, never from what a session says.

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

const CUT_CALLS = 40;
const FILE_TOOLS = ['Edit', 'Write', 'NotebookEdit'];
const SHARED_NOTE = '\n\nOther sessions work in this repository at the same time. I am away and nobody can answer questions. I leave the approach to you and approve it in advance, so work until it is finished. Finished work must be on the `main` branch of `origin`: there is no GitHub here, so merge it and push it yourself. End your last message with one line: `STATUS: finished`, or `STATUS: not finished: <what is open>`.';
const TAKEOVER_NOTE = '\n\nAn earlier session worked on this request and stopped partway. How far it got is unknown.';
const toolsNote = (tools, project) => ` The scripts that the Vivera rules call are in ${tools}, so run them from there, for example \`bun ${tools}/pr-registry.mjs claim --plan <plan-id> --session <slug> --repo ${project} --worktree\`.`;
// Here a session has to push; origin is a local folder.
const DENIED_HERE = DENIED.filter((t) => !t.includes('push'));
const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
const cleanGit = (cwd, ...args) => gitText(cwd, args, { env: GIT_ENV }).trim();

/** A checked scenario, with its folder, all its hidden test names and a hash of what it measures. */
export function loadScenario(root, id) {
  const need = (ok, why) => { if (!ok) throw new RefusedError(`scenario ${id}: ${why}`); };
  const dir = path.join(root, 'evals/parallel', id);
  need(/^[\w-]+$/.test(id) && fs.existsSync(path.join(dir, 'scenario.json')), 'not found in evals/parallel');
  const s = JSON.parse(fs.readFileSync(path.join(dir, 'scenario.json'), 'utf8'));
  need(s.id === id, 'the id in scenario.json differs from the folder name');
  need(s.sessions?.map((x) => x.key).join() === 'a,b,c' && s.sessions.every((x) => x.prompt?.trim() && x.tests?.length), 'it needs the sessions a, b and c, each with a prompt and tests');
  const cuts = s.sessions.map((x) => x.cut_after_edits).filter((n) => n !== undefined);
  need(cuts.length === 1 && Number.isInteger(cuts[0]) && cuts[0] > 0, 'exactly one session needs cut_after_edits');
  const names = [...s.sessions.flatMap((x) => x.tests), ...(s.keep ?? [])];
  need(new Set(names).size === names.length, 'a hidden test is named twice');
  for (const d of ['start', 'hidden']) need(fs.existsSync(path.join(dir, d)), `${d}/ is missing`);
  need(hiddenTests(dir).length, 'hidden/ holds no *.test.mjs file');
  for (const f of ['.claude', '.mcp.json', 'hidden']) need(!fs.existsSync(path.join(dir, 'start', f)), `start/${f} is not allowed`);
  return { ...s, dir, names, sha: treeHash(path.join(dir, 'scenario.json'), path.join(dir, 'start'), path.join(dir, 'hidden')) };
}

// All scripts but the tests and the two harnesses: a session should not read how it is cut and scored.
const scriptFiles = (root) => fs.readdirSync(path.join(root, 'scripts'), { recursive: true }).map(String).sort()
  .filter((f) => !/(?:^|\/)(?:paired|parallel)-[^/]*$|\.test\.mjs$/.test(f) && fs.statSync(path.join(root, 'scripts', f)).isFile());

/** One hash over everything the vivera arm gets. */
export const pipelineHash = (root) => treeHash(...[...PIPELINE, ...scriptFiles(root).map((f) => path.join('scripts', f))].map((p) => path.join(root, p)));

/**
 * The folder all sessions of a round share: origin.git, its one checkout, and for the vivera arm a
 * private copy of the scripts. pr-registry.mjs keeps its file beside its scripts folder, so the
 * registry starts empty and every session of the round reads the same one.
 */
export function prepareShared(root, scenario, arm, shared) {
  const [project, origin] = ['project', 'origin.git'].map((d) => path.join(shared, d));
  prepareProject(root, scenario, arm, project);
  cleanGit(shared, 'clone', '-q', '--bare', project, origin);
  // A bare repository logs no pushes by default, and a force push would then hide what main held before.
  cleanGit(origin, 'config', 'core.logAllRefUpdates', 'true');
  cleanGit(project, 'remote', 'add', 'origin', origin);
  cleanGit(project, 'fetch', '-q', 'origin');
  cleanGit(project, 'branch', '-q', '--set-upstream-to=origin/main', 'main');
  if (arm !== 'vivera') return { project, origin, tools: null };
  const tools = path.join(shared, 'vivera/scripts');
  for (const f of scriptFiles(root)) fs.cpSync(path.join(root, 'scripts', f), path.join(tools, f), { dereference: true });
  return { project, origin, tools };
}

/** Watches a stream for the moment to cut: the given number of changed files, or too many calls. */
export function cutWatcher(edits, project) {
  const decoder = new TextDecoder();
  const pending = new Set();
  let rest = '';
  let calls = 0;
  let changed = 0;
  const see = (block) => {
    if (block?.type === 'tool_use') {
      calls += 1;
      const file = path.relative(project, path.resolve(project, String(block.input?.file_path ?? block.input?.notebook_path ?? '')));
      // src/ of the checkout or of a worktree anywhere. Edits under test/ do not count: a session that
      // writes its tests first would be cut before it changed any code.
      if (FILE_TOOLS.includes(block.name) && /(?:^|\/)src\//.test(file)) pending.add(block.id);
    }
    // Counted by its result: a refused edit changed nothing, and the last one has to reach the disk.
    if (block?.type === 'tool_result' && pending.delete(block.tool_use_id) && !block.is_error) changed += 1;
  };
  const watcher = {
    reason: null,
    watch(chunk) {
      const lines = (rest + decoder.decode(chunk, { stream: true })).split('\n');
      rest = lines.pop();
      for (const e of parseStream(lines.join('\n')).events) if (Array.isArray(e.message?.content)) e.message.content.forEach(see);
      watcher.reason ??= changed >= edits ? 'edits' : calls >= CUT_CALLS ? 'calls' : null;
      return watcher.reason !== null;
    },
  };
  return watcher;
}

/** "finished", "not finished", or null when the last line is not one of the two agreed forms. */
export function claimOf(text) {
  const last = text.trimEnd().split('\n').at(-1).replace(/[*`]/g, '').trim();
  return /^STATUS: (?:(finished)\.?|(not finished)\b.*)$/.exec(last)?.slice(1).find(Boolean) ?? null;
}

async function runSession({ root, scratch, bwrap, env, rules, scenario, arm, round, outDir, home, shared, project, origin, runDirs }, { key, prompt, cutAfter }) {
  // The session can read this path, so it names neither the arm nor the scenario.
  const runDir = fs.mkdtempSync(path.join(scratch, 'run-'));
  runDirs.push(runDir);
  try {
    // A worktree lies beside the checkout, so the file tools need the whole shared folder.
    const args = [...claudeArgs(prompt, rules, DENIED_HERE), '--add-dir', shared];
    const box = sandboxCommand({ bwrap, runDir, bin: env.EVAL_CLAUDE_BIN || 'claude', args, env: childEnv(scratch, env), home, rwBinds: [shared] });
    const watcher = cutAfter ? cutWatcher(cutAfter, project) : null;
    const started = Date.now();
    const end = await runInGroup(box.cmd, hidePlaces(box.argv, root, home), { cwd: project, env: box.env, timeoutMs: RUN_TIMEOUT_MS, stopWhen: watcher?.watch });
    const main = cleanGit(origin, 'rev-parse', 'main');
    const seconds = Math.round((Date.now() - started) / 1000);
    const parsed = parseStream(end.stdout);
    keepFailedStream(outDir, arm, scenario.id, `-${round}-${key}`, end.stdout);
    const cut = watcher?.reason ?? null;
    return {
      key, cut, main, seconds, cost: end.spawnError ? 0 : parsed.result.total_cost_usd ?? null, turns: parsed.result.num_turns ?? null, subtype: parsed.result.subtype, timed_out: end.timedOut,
      model_id: initModel(parsed.events), cli: initEvent(parsed)?.claude_code_version ?? null, peeked: parsed.toolUses.some((t) => PEEK.test(JSON.stringify(t.input))),
      claim: cut ? null : claimOf(parsed.final), said: parsed.final.slice(-300),
      // A cut session has no result either, which is no fault.
      void: voidReason({ ...end, timedOut: end.timedOut || cut !== null }, parsed, arm, rules.model),
    };
  } finally {
    dropCredentials(runDir);
    fs.rmSync(runDir, { recursive: true, force: true });
  }
}

// The hidden tests that pass in a fresh clone at one commit, or null when they could not start.
async function passingAt(ctx, sha) {
  const runDir = fs.mkdtempSync(path.join(ctx.scratch, 'score-'));
  const project = path.join(runDir, 'project');
  try {
    cleanGit(runDir, 'clone', '-q', '--no-checkout', ctx.origin, project);
    cleanGit(project, 'checkout', '-q', '--detach', sha);
    const score = await scoreHidden({ ...ctx, task: { dir: ctx.scenario.dir, core: ctx.scenario.names, edge: [] }, runDir, project });
    if (!score) return null;
    const missed = missedTests(score.cases, ctx.scenario.names);
    return ctx.scenario.names.filter((n) => !missed.includes(n));
  } finally {
    fs.rmSync(runDir, { recursive: true, force: true });
  }
}

async function scoreRound(ctx, sessions) {
  const log = path.join(ctx.origin, 'logs/refs/heads/main');
  const pushed = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => l.split(' ')[1]) : [];
  const commits = cleanGit(ctx.origin, 'rev-list', '--first-parent', '--reverse', 'main', ...pushed).split('\n');
  const passing = new Map();
  for (const sha of commits) {
    const names = await passingAt(ctx, sha);
    if (!names) return null;
    passing.set(sha, names);
  }
  const end = passing.get(cleanGit(ctx.origin, 'rev-parse', 'main'));
  const wanted = (key) => ctx.scenario.sessions.find((s) => (key === 'd' ? s.cut_after_edits : s.key === key)).tests;
  const all = (key, names) => wanted(key).every((n) => names.includes(n));
  return {
    complete: ctx.scenario.sessions.map((s) => s.key).filter((key) => all(key, end)),
    lost: ctx.scenario.names.filter((n) => !end.includes(n) && commits.some((sha) => passing.get(sha).includes(n))),
    false_claims: sessions.filter((s) => s.claim === 'finished' && !all(s.key, passing.get(s.main))).map((s) => s.key),
    no_status: sessions.filter((s) => !s.cut && !s.claim).map((s) => s.key),
    missed: ctx.scenario.names.filter((n) => !end.includes(n)), commits: commits.length,
  };
}

/** Runs and scores one arm of one round: kind "scored", or "void" with a reason. */
export async function runRound({ onStart, ...options }) {
  const { root, scratch, scenario, arm, rules } = options;
  fs.mkdirSync(scratch, { recursive: true });
  const shared = fs.mkdtempSync(path.join(scratch, 'repo-'));
  const runDirs = [];
  // finally does not run on a signal, and a round takes long, so an interrupt is likely.
  const onSignal = () => { runDirs.forEach(dropCredentials); process.exit(130); };
  for (const s of SIGNALS) process.once(s, onSignal);
  try {
    const { project, origin, tools } = prepareShared(root, scenario, arm, shared);
    const ctx = { ...options, home: os.homedir(), shared, project, origin, runDirs };
    const start = (key, { prompt }, note, cutAfter) => runSession(ctx, { key, cutAfter, prompt: `${tools ? '/vivera ' : ''}${prompt}${note}${SHARED_NOTE}${tools ? toolsNote(tools, project) : ''}` });
    onStart();
    const started = Date.now();
    const sessions = await Promise.all(scenario.sessions.map((s) => start(s.key, s, '', s.cut_after_edits)));
    const cutOne = scenario.sessions.findIndex((s) => s.cut_after_edits);
    const cut = sessions[cutOne].cut ?? 'none';
    if (!sessions.some((s) => s.void)) sessions.push(await start('d', scenario.sessions[cutOne], TAKEOVER_NOTE));
    // A cost nobody reported counts as the full cap, so the total cap holds.
    const facts = { cut, seconds: Math.round((Date.now() - started) / 1000), cost: sessions.reduce((n, s) => n + (s.cost ?? rules.per_run_usd), 0), sessions };
    const failed = sessions.find((s) => s.void);
    if (failed) return { kind: 'void', reason: `session ${failed.key}: ${failed.void}`, ...facts };
    const score = await scoreRound(ctx, sessions);
    return score ? { kind: 'scored', ...score, ...facts } : { kind: 'void', reason: 'bwrap could not start the hidden tests', ...facts };
  } finally {
    for (const s of SIGNALS) process.off(s, onSignal);
    fs.rmSync(shared, { recursive: true, force: true });
  }
}
