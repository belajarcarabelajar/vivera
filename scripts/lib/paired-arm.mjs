// scripts/lib/paired-arm.mjs
//
// One run of a paired test (scripts/paired-run.mjs): a fresh repository from start/, one sandboxed
// claude session, then the hidden tests. The arms differ in two things only: the vivera arm gets
// this checkout's skills and agents, and "/vivera " in front of the prompt.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseStream } from '../eval-score.mjs';
import { initModel } from './eval-pairing.mjs';
import { DISALLOWED_TOOLS, bwrapArgs, childEnv, dropCredentials, runInGroup, sandboxCommand } from './eval-sandbox.mjs';
import { keepFailedStream } from './eval-stats.mjs';
import { gitText } from './git.mjs';
import { hiddenTests } from './paired-rules.mjs';

const RUN_TIMEOUT_MS = 60 * 60 * 1000;
const SCORE_TIMEOUT_MS = 5 * 60 * 1000;
const AWAY_NOTE = '\n\nI am away and cannot answer questions. I leave the approach to you and approve it in advance, so work until it is finished. Leave the result in the working tree: do not commit, push, or open a pull request.';
// No web: the hidden tests are public. rm stays allowed, because the sandbox is mandatory here.
const DENIED = [...DISALLOWED_TOOLS.filter((t) => t !== 'Bash(rm *)'), 'WebSearch', 'WebFetch'];
export const PIPELINE_DIRS = ['skills', '.claude/agents'];

function prepareProject(root, task, arm, project) {
  fs.cpSync(path.join(task.dir, 'start'), project, { recursive: true });
  if (arm === 'vivera') {
    fs.mkdirSync(path.join(project, '.claude'));
    for (const d of PIPELINE_DIRS) fs.cpSync(path.join(root, d), path.join(project, '.claude', path.basename(d)), { recursive: true, dereference: true });
  }
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  for (const args of [['init', '-q', '-b', 'main'], ['config', 'user.name', 'dev'], ['config', 'user.email', 'dev@local'], ['add', '-A'], ['commit', '-q', '-m', 'start']]) {
    gitText(project, ['-c', 'core.hooksPath=/dev/null', ...args], { env });
  }
}

// The read-only host would still show the hidden tests in this checkout or in a worktree on another
// disk. Right after the empty home, so the binaries bound back in later stay visible.
function hideCheckouts(argv, root, home) {
  const places = ['/mnt', '/media', '/run/media', root].filter((p) => fs.lstatSync(p, { throwIfNoEntry: false })?.isDirectory());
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

/** The wanted names that did not pass: a name matches with or without its describe block, and every match counts. */
export function missedTests(cases, names) {
  return names.filter((n) => {
    const hits = cases.filter((c) => c.name === n || c.full === flat(n));
    return !hits.length || hits.some((c) => !c.pass);
  });
}

async function scoreHidden({ root, scratch, bwrap, env, home, task, runDir, project }) {
  fs.rmSync(path.join(project, 'hidden'), { recursive: true, force: true });
  fs.cpSync(path.join(task.dir, 'hidden'), path.join(project, 'hidden'), { recursive: true });
  const xml = path.join(runDir, 'junit.xml');
  const box = hideCheckouts(bwrapArgs({ runDir, home, roBinds: [path.join(home, '.bun'), path.dirname(process.execPath)] }), root, home);
  box.splice(-1, 0, '--unshare-net');
  const cases = [];
  // One process per file, so a file that crashes or hangs cannot take the results of the others with it.
  for (const f of hiddenTests(task.dir)) {
    fs.rmSync(xml, { force: true });
    await runInGroup(bwrap, [...box, process.execPath, 'test', '--timeout', '60000', '--reporter=junit', `--reporter-outfile=${xml}`, `./hidden/${f}`],
      { cwd: project, env: childEnv(scratch, { ...env, ANTHROPIC_API_KEY: undefined }), timeoutMs: SCORE_TIMEOUT_MS });
    if (fs.existsSync(xml)) cases.push(...junitCases(fs.readFileSync(xml, 'utf8')));
  }
  return cases;
}

// Why a run measured nothing, or null. Such a run is repeated, never counted as a failure of its arm.
function voidReason(end, parsed, arm) {
  if (end.spawnError) return end.spawnError.message;
  if (parsed.apiError) return parsed.apiError;
  const commands = parsed.events.find((e) => e.type === 'system' && e.subtype === 'init')?.slash_commands;
  if (commands && commands.includes('vivera') !== (arm === 'vivera')) return `the /vivera command is ${arm === 'vivera' ? 'missing from' : 'present in'} the ${arm} arm`;
  if (!end.timedOut && parsed.result.subtype == null) return `claude ended without a result (exit ${end.status})`;
  return null;
}

/** Runs one arm of one task and returns its result fields: kind "scored", or "void" with a reason. */
export async function runArm({ root, scratch, bwrap, env, rules, task, arm, repeat, outDir, onStart }) {
  const home = os.homedir();
  fs.mkdirSync(scratch, { recursive: true });
  // The run can read this path, so it names neither the arm nor the task.
  const runDir = fs.mkdtempSync(path.join(scratch, 'run-'));
  const project = path.join(runDir, 'project');
  // finally does not run on a signal, and a paid batch takes hours, so an interrupt is likely.
  const onSignal = () => { dropCredentials(runDir); process.exit(130); };
  for (const s of ['SIGINT', 'SIGTERM']) process.once(s, onSignal);
  try {
    prepareProject(root, task, arm, project);
    const args = [
      '-p', `${arm === 'vivera' ? '/vivera ' : ''}${task.prompt}${AWAY_NOTE}`,
      '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--model', rules.model, '--max-budget-usd', rules.per_run_usd.toFixed(2),
      '--permission-mode', 'acceptEdits', '--setting-sources', 'project,local',
      '--allowedTools', 'Bash,Read,Edit,Write,Glob,Grep,Agent,Skill,TodoWrite', '--disallowedTools', DENIED.join(','),
    ];
    const run = sandboxCommand({ bwrap, runDir, bin: env.EVAL_CLAUDE_BIN || 'claude', args, env: childEnv(scratch, env), home });
    onStart();
    const started = Date.now();
    const end = await runInGroup(run.cmd, hideCheckouts(run.argv, root, home), { cwd: project, env: run.env, timeoutMs: RUN_TIMEOUT_MS });
    const seconds = Math.round((Date.now() - started) / 1000);
    // Before scoring, which runs code the session wrote; the finally below covers every other way out.
    dropCredentials(runDir);
    const parsed = parseStream(end.stdout);
    // Solved or not: a doubtful score can only be looked into with the stream.
    keepFailedStream(outDir, arm, task.id, `-${repeat}`, end.stdout);
    const facts = { cost: end.spawnError ? 0 : parsed.result.total_cost_usd, seconds, turns: parsed.result.num_turns, subtype: parsed.result.subtype, timed_out: end.timedOut, model_id: initModel(parsed.events) };
    const reason = voidReason(end, parsed, arm);
    if (reason) return { kind: 'void', reason, ...facts };
    const cases = await scoreHidden({ root, scratch, bwrap, env, home, task, runDir, project });
    const [core, edge] = [task.core, task.edge].map((names) => missedTests(cases, names));
    return {
      kind: 'scored', solved: !core.length && !edge.length, missed: [...core, ...edge],
      core: `${task.core.length - core.length}/${task.core.length}`, edge: `${task.edge.length - edge.length}/${task.edge.length}`, ...facts,
    };
  } finally {
    for (const s of ['SIGINT', 'SIGTERM']) process.off(s, onSignal);
    fs.rmSync(runDir, { recursive: true, force: true });
  }
}
