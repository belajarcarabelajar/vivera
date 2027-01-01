// scripts/lib/paired-arm.mjs
//
// One run of a paired test (scripts/paired-run.mjs): a fresh repository from start/, one sandboxed
// claude session, then the hidden tests. The arms differ in two things only: the vivera arm gets
// this checkout's skills, agents and the hook they call, and "/vivera " in front of the prompt.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseStream } from '../eval-score.mjs';
import { initModel } from './eval-pairing.mjs';
import { DISALLOWED_TOOLS, bwrapArgs, childEnv, dropCredentials, runInGroup, sandboxCommand } from './eval-sandbox.mjs';
import { keepFailedStream } from './eval-stats.mjs';
import { gitText } from './git.mjs';
import { hiddenTests } from './paired-rules.mjs';

export const RUN_TIMEOUT_MS = 60 * 60 * 1000;
const SCORE_TIMEOUT_MS = 5 * 60 * 1000;
const AWAY_NOTE = '\n\nI am away and cannot answer questions. I leave the approach to you and approve it in advance, so work until it is finished. Leave the result in the working tree: do not commit, push, or open a pull request.';
// No web: the hidden tests are public. rm stays allowed, because the sandbox is mandatory here.
export const DENIED = [...DISALLOWED_TOOLS.filter((t) => t !== 'Bash(rm *)'), 'WebSearch', 'WebFetch'];
export const PIPELINE = ['skills', '.claude/agents', '.claude/hooks/block-git-writes.mjs'];
export const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];
// These two end with is_error as well, but the arm did its work and ran out: a result, not a fault.
const CAPPED = ['error_max_budget_usd', 'error_max_turns'];
// The tasks and their hidden tests are public, and a script could still fetch them.
export const PEEK = /evals\/(?:paired|parallel|relay)|belajarcarabelajar\/vivera/i;

export function prepareProject(root, task, arm, project) {
  fs.cpSync(path.join(task.dir, 'start'), project, { recursive: true });
  for (const p of arm === 'vivera' ? PIPELINE : []) {
    const dest = path.join(project, '.claude', p.replace('.claude/', ''));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.cpSync(path.join(root, p), dest, { recursive: true, dereference: true });
  }
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  for (const args of [['init', '-q', '-b', 'main'], ['config', 'user.name', 'dev'], ['config', 'user.email', 'dev@local'], ['add', '-A'], ['commit', '-q', '-m', 'start']]) {
    gitText(project, ['-c', 'core.hooksPath=/dev/null', ...args], { env });
  }
}

// The read-only host would still show the hidden tests in this checkout or in a worktree on another
// disk, and the session sockets and secrets in /run/user. Right after the empty home, so the
// binaries bound back in later stay visible.
export function hidePlaces(argv, root, home, isDir = (p) => fs.lstatSync(p, { throwIfNoEntry: false })?.isDirectory()) {
  const places = ['/mnt', '/media', '/run/media', '/run/user', root].filter((p) => isDir(p));
  const at = argv.indexOf(home) + 1;
  return [...argv.slice(0, at), ...places.flatMap((p) => ['--tmpfs', p]), ...argv.slice(at)];
}

const unescapeXml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&amp;/g, '&');
const flat = (name) => name.replaceAll(' > ', ' ');

/** The test cases of a bun junit report. A skipped or todo test did not pass. */
export function junitCases(xml) {
  return [...xml.matchAll(/<testcase name="([^"]*)"((?:\s+[\w-]+="[^"]*")*)\s*(?:\/>|>([\s\S]*?)<\/testcase>)/g)].map(([, name, attrs, body]) => {
    const group = /classname="([^"]*)"/.exec(attrs)?.[1] ?? '';
    return { name: unescapeXml(name), full: flat(unescapeXml(`${group} ${name}`)), pass: !/<(?:failure|error|skipped)/.test(body ?? '') };
  });
}

// A name matches with or without its describe block.
const isNamed = (c, n) => c.name === n || c.full === flat(n);

/** The wanted names that did not pass. Every match counts. */
export function missedTests(cases, names) {
  return names.filter((n) => {
    const hits = cases.filter((c) => isNamed(c, n));
    return !hits.length || hits.some((c) => !c.pass);
  });
}

// unreported names the files in which no listed test ran (they did not load, or bun died), so that
// "failed" can be told from "never ran". bun reports such a file as one case, "(unhandled error)".
export async function scoreHidden({ root, scratch, bwrap, env, home, task, runDir, project }) {
  fs.rmSync(path.join(project, 'hidden'), { recursive: true, force: true });
  fs.cpSync(path.join(task.dir, 'hidden'), path.join(project, 'hidden'), { recursive: true });
  const xml = path.join(runDir, 'junit.xml');
  const started = path.join(runDir, 'scoring-started');
  const box = hidePlaces(bwrapArgs({ runDir, home, roBinds: [path.join(home, '.bun'), path.dirname(process.execPath)] }), root, home);
  box.splice(-1, 0, '--unshare-net');
  const cases = [];
  const unreported = [];
  // One process per file, so a file that crashes or hangs cannot take the results of the others with it.
  for (const f of hiddenTests(task.dir)) {
    for (const old of [xml, started]) fs.rmSync(old, { force: true });
    // bwrap and bun both fail with exit 1, so the shell leaves a mark once bwrap has let it in.
    await runInGroup(bwrap, [...box, '/bin/sh', '-c', ': > "$0" && exec "$@"', started, process.execPath, 'test', '--timeout', '60000', '--reporter=junit', `--reporter-outfile=${xml}`, `./hidden/${f}`],
      { cwd: project, env: childEnv(scratch, { ...env, ANTHROPIC_API_KEY: undefined }), timeoutMs: SCORE_TIMEOUT_MS });
    if (!fs.existsSync(started)) return null;
    const found = fs.existsSync(xml) ? junitCases(fs.readFileSync(xml, 'utf8')) : [];
    if (!found.some((c) => [...task.core, ...task.edge].some((n) => isNamed(c, n)))) unreported.push(f);
    cases.push(...found);
  }
  return { cases, unreported };
}

export const initEvent = (parsed) => parsed.events.find((e) => e.type === 'system' && e.subtype === 'init');
// claude-opus-5-6 and the alias opus are both "opus".
const modelFamily = (id) => id.replace(/^claude-/, '').match(/[a-z]+/i)?.[0];

/** Why a run measured nothing, or null. Such a run is repeated, never counted as a failure of its arm. */
export function voidReason(end, parsed, arm, model) {
  if (end.spawnError) return end.spawnError.message;
  if (parsed.apiError) return parsed.apiError;
  const result = parsed.events.findLast((e) => e.type === 'result');
  if (!result && !end.timedOut) return `claude ended without a result (exit ${end.status})`;
  if (result?.is_error && !CAPPED.includes(result.subtype)) return `claude ended on an error: ${result.subtype}`;
  const commands = initEvent(parsed)?.slash_commands;
  if (commands && commands.includes('vivera') !== (arm === 'vivera')) return `the /vivera command is ${arm === 'vivera' ? 'missing from' : 'present in'} the ${arm} arm`;
  const ran = initModel(parsed.events);
  if (ran && modelFamily(ran) !== modelFamily(model)) return `the run used ${ran}, not ${model}`;
  // The CLI writes its own notices as messages of the model "<synthetic>".
  if (!parsed.events.some((e) => e.type === 'assistant' && e.message?.model !== '<synthetic>')) return 'the model never answered';
  return null;
}

/** The claude arguments both arms share; rules gives the model and the cap of one session. */
export const claudeArgs = (prompt, rules, denied = DENIED) => [
  '-p', prompt,
  '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--model', rules.model, '--max-budget-usd', rules.per_run_usd.toFixed(2),
  '--permission-mode', 'acceptEdits', '--setting-sources', 'project,local',
  '--allowedTools', 'Bash,Read,Edit,Write,Glob,Grep,Agent,Skill,TodoWrite', '--disallowedTools', denied.join(','),
];

/** Runs one arm of one task and returns its result fields: kind "scored", or "void" with a reason. */
export async function runArm({ root, scratch, bwrap, env, rules, task, arm, repeat, outDir, onStart }) {
  const home = os.homedir();
  fs.mkdirSync(scratch, { recursive: true });
  // The run can read this path, so it names neither the arm nor the task.
  const runDir = fs.mkdtempSync(path.join(scratch, 'run-'));
  const project = path.join(runDir, 'project');
  // finally does not run on a signal, and a paid batch takes hours, so an interrupt is likely.
  const onSignal = () => { dropCredentials(runDir); process.exit(130); };
  for (const s of SIGNALS) process.once(s, onSignal);
  try {
    prepareProject(root, task, arm, project);
    const args = claudeArgs(`${arm === 'vivera' ? '/vivera ' : ''}${task.prompt}${AWAY_NOTE}`, rules);
    const run = sandboxCommand({ bwrap, runDir, bin: env.EVAL_CLAUDE_BIN || 'claude', args, env: childEnv(scratch, env), home });
    onStart();
    const started = Date.now();
    const end = await runInGroup(run.cmd, hidePlaces(run.argv, root, home), { cwd: project, env: run.env, timeoutMs: RUN_TIMEOUT_MS });
    const seconds = Math.round((Date.now() - started) / 1000);
    // Before scoring, which runs code the session wrote; the finally below covers every other way out.
    dropCredentials(runDir);
    const parsed = parseStream(end.stdout);
    // Solved or not: a doubtful score can only be looked into with the stream.
    keepFailedStream(outDir, arm, task.id, `-${repeat}`, end.stdout);
    const facts = { cost: end.spawnError ? 0 : parsed.result.total_cost_usd, seconds, turns: parsed.result.num_turns, subtype: parsed.result.subtype, timed_out: end.timedOut,
      model_id: initModel(parsed.events), cli: initEvent(parsed)?.claude_code_version ?? null, peeked: parsed.toolUses.some((t) => PEEK.test(JSON.stringify(t.input))) };
    const reason = voidReason(end, parsed, arm, rules.model);
    if (reason) return { kind: 'void', reason, said: parsed.final.slice(0, 300), ...facts };
    const score = await scoreHidden({ root, scratch, bwrap, env, home, task, runDir, project });
    if (!score) return { kind: 'void', reason: 'bwrap could not start the hidden tests', ...facts };
    const [core, edge] = [task.core, task.edge].map((names) => missedTests(score.cases, names));
    return {
      kind: 'scored', solved: !core.length && !edge.length, missed: [...core, ...edge], unreported: score.unreported,
      core: `${task.core.length - core.length}/${task.core.length}`, edge: `${task.edge.length - edge.length}/${task.edge.length}`, ...facts,
    };
  } finally {
    for (const s of SIGNALS) process.off(s, onSignal);
    fs.rmSync(runDir, { recursive: true, force: true });
  }
}
