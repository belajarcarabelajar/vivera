#!/usr/bin/env bun
// scripts/eval-run.mjs
//
// Runner half of the pipeline micro-eval. Each scenario in evals/scenarios/ runs
// one capped `claude -p` session against a throwaway git repository built from
// evals/fixtures/<fixture>, with this branch's skills and sprites installed as
// project files, and is scored by scripts/eval-score.mjs.
//
// Usage:
//   bun scripts/eval-run.mjs [--list] [--only <id,id>] [--budget-usd <total>]
//                            [--out <file.json>] [--baseline <file.json>] [--keep]
//                            [--no-invoke] [--no-sandbox] [--scenarios <dir>]
//                            [--repeat <odd n>] [--confirm-flips <even k>] [--no-early-stop]
//                            [--model <m>] [--advisor <m>] [--rescore <out.json> [--judge]]
// The last three set the repeated attempts behind each verdict and the flaky rule:
// scripts/lib/eval-repeat.mjs. Console and file output: scripts/lib/eval-run-report.mjs.
//
// A scenario's prompt is sent as `/<invoke> <prompt>`, invoke defaulting to the
// orchestrator skill, because a plain headless prompt never loads the pipeline
// rules. `invoke: false` or --no-invoke sends it bare, as a bare-model control.
//
// --scenarios exists for the tests; fixtures are read from <dir>/../fixtures.
// EVAL_CLAUDE_BIN replaces the claude binary (tests use a stub), EVAL_TMP_ROOT
// replaces /tmp/vivera-eval and is refused inside the home directory.
//
// Each claude run goes through bwrap (scripts/lib/eval-sandbox.mjs) when it exists:
// the host is read-only with an empty home, and only the run dir is writable. Without bwrap
// the runner warns and runs unsandboxed; --no-sandbox turns it off. EVAL_BWRAP
// replaces /usr/bin/bwrap for the tests.
//
// Exit: 0 all pass (with --baseline: no regression and no skip), else 1; 2 usage, or a baseline made on
// another model, which only the first attempt can show; 3 a claude run or judge call ended on a login
// or API error, so the run stopped there and wrote no report (scripts/lib/eval-api-error.mjs).

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { deniedToolNames } from './eval-score.mjs';
import { ApiStop } from './lib/eval-api-error.mjs';
import { runTurns, sessionFlags, turnsOf, turnsProblem } from './lib/eval-turns.mjs';
import { scoreAttempt } from './lib/eval-attempt.mjs';
import { judgeAttempt, judgeCachePath, judgeCostLine, meteredJudgeCall } from './lib/eval-judge.mjs';
import { FLAKY_ATTEMPTS, baselineMap, invokeMismatch, runRepeated } from './lib/eval-repeat.mjs';
import { USAGE, UsageError, parseArgs } from './lib/eval-args.mjs';
import { checkModelIds, initModel, pairingArgs, pairingMismatch } from './lib/eval-pairing.mjs';
import { line, localDate, printComparison, printStale, printSummary, writeReport } from './lib/eval-run-report.mjs';
import { keepFailedStream, keepReplay, pruneStreamRuns, replayPath } from './lib/eval-stats.mjs';
import { rescoreRun } from './lib/eval-rescore.mjs';
import { scenarioFingerprint, staleIds } from './lib/eval-fingerprint.mjs';
import { DISALLOWED_TOOLS, EVAL_NOTE, runExitCode, allowedTools, childEnv, dropCredentials, runInGroup, sandboxCommand, scratchRoot } from './lib/eval-sandbox.mjs';
import { RefusedError, generateProblem } from './lib/eval-hooks.mjs';
import { buildFixture, collectFacts } from './lib/eval-fixture.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// EVAL_SCENARIO_TIMEOUT_S exists for the tests, which need a run killed in seconds.
const RUN_TIMEOUT_S = Number(process.env.EVAL_SCENARIO_TIMEOUT_S) > 0 ? Number(process.env.EVAL_SCENARIO_TIMEOUT_S) : 300;
const DEFAULT_INVOKE = 'vivera';
// One ceiling for every run: a per-scenario figure the model can see made it skip work to save money.
const RUN_CEILING_USD = 2;
const PERMISSION_MODES = new Set(['dontAsk', 'default', 'acceptEdits', 'plan']);
// Set once in main from --model and --advisor.
let PAIRING = { model: null, advisor: null };

function validateScenario(s, file, skills) {
  const bad = (why) => new UsageError(`${file}: ${why}`);
  if (!s || typeof s !== 'object') throw bad('not a JSON object');
  for (const k of ['id', 'fixture']) if (typeof s[k] !== 'string' || !s[k]) throw bad(`missing ${k}`);
  const shape = turnsProblem(s) || generateProblem(s.generate);
  if (shape) throw bad(shape);
  // The judge reads the final message and the end-of-run files, so a judge on one turn would grade the wrong turn.
  if ((s.turns ?? []).some((t) => (t?.assertions ?? []).some((a) => a?.type === 'judge'))) throw bad('judge is refused in turns[].assertions; put it in the top-level assertions');
  if (!Number.isInteger(s.max_turns) || s.max_turns < 1) throw bad('max_turns must be a positive integer');
  if (s.permission_mode === 'bypassPermissions') throw bad('permission_mode bypassPermissions is refused: it lets the agent under test run any command here');
  if (!PERMISSION_MODES.has(s.permission_mode)) throw bad(`permission_mode must be one of ${[...PERMISSION_MODES].join(', ')}`);
  if (s.allowed_tools != null && s.extra_allowed_tools != null) throw bad('set allowed_tools or extra_allowed_tools, not both');
  for (const key of ['allowed_tools', 'extra_allowed_tools']) {
    const list = s[key];
    if (list != null && (!Array.isArray(list) || list.length === 0 || !list.every((t) => typeof t === 'string' && t.trim() !== ''))) {
      throw bad(`${key} must be a non-empty array of tool names`);
    }
  }
  if (s.invoke !== undefined && s.invoke !== false && !(typeof s.invoke === 'string' && skills.has(s.invoke))) {
    throw bad(`invoke must be false or one of the installed skills, got ${JSON.stringify(s.invoke)}`);
  }
  if (s.overlay != null && (typeof s.overlay !== 'object' || Array.isArray(s.overlay))) throw bad('overlay must be a map of path to content');
  return s;
}

// The skill directories installRules copies into every fixture.
function installedSkills() {
  const src = path.join(ROOT, 'skills');
  return new Set(fs.readdirSync(src).filter((n) => fs.statSync(fs.realpathSync(path.join(src, n))).isDirectory()));
}

function loadScenarios(dir) {
  if (!fs.existsSync(dir)) throw new UsageError(`scenario directory not found: ${dir}`);
  const skills = installedSkills();
  const scenarios = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => {
    let data;
    try {
      data = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    } catch (err) {
      throw new UsageError(`${f}: ${err.message}`);
    }
    return validateScenario(data, f, skills);
  });
  const seen = new Set();
  for (const s of scenarios) {
    if (seen.has(s.id)) throw new UsageError(`duplicate scenario id: ${s.id}`);
    seen.add(s.id);
  }
  return scenarios;
}

// Rounded down to the cent so the cap never exceeds what is left, and never zero.
function ceiling(remaining) {
  return Math.max(0.01, Math.floor(Math.min(RUN_CEILING_USD, remaining) * 100 + 1e-9) / 100);
}

async function runClaude(scenario, dir, budget, invoke, root, bwrap, turn) {
  const bin = process.env.EVAL_CLAUDE_BIN || 'claude';
  const args = [
    '-p', invoke ? `/${invoke} ${turn.prompt}` : turn.prompt,
    '--output-format', 'stream-json', '--verbose',
    '--max-turns', String(scenario.max_turns),
    '--permission-mode', scenario.permission_mode,
    '--allowedTools', allowedTools(scenario, dir).join(','),
    '--disallowedTools', DISALLOWED_TOOLS.join(','),
    '--append-system-prompt', EVAL_NOTE,
    ...sessionFlags(turn.session),
    '--max-budget-usd', budget.toFixed(2),
    '--setting-sources', 'project,local',
    ...pairingArgs(PAIRING),
  ];
  const run = bwrap ? sandboxCommand({ bwrap: bwrap.bin, runDir: bwrap.runDir, bin, args, env: childEnv(root) }) : { cmd: bin, argv: args, env: childEnv(root) };
  return runInGroup(run.cmd, run.argv, { cwd: dir, env: run.env, timeoutMs: RUN_TIMEOUT_S * 1000 });
}

async function runScenario(scenario, fixturesDir, runDir, budget, invoke, keep, index, bwrap, attempt, evalsDir) {
  const started = Date.now();
  // A path naming the scenario tells the agent what is tested and leaks into scored commands.
  const nth = attempt ? `-${attempt + 1}` : '';
  const dest = path.join(runDir, `${String(index + 1).padStart(2, '0')}${nth}`, 'project');
  const base = { id: scenario.id, invoke, model: PAIRING.model, advisor: PAIRING.advisor, turns: null, cost: 0, usage: null, permission_denials: [] };
  let initialSha;
  try {
    initialSha = buildFixture(scenario, fixturesDir, dest);
  } catch (err) {
    if (!(err instanceof RefusedError)) throw err;
    return { ...base, pass: false, results: [{ type: 'fixture', pass: false, detail: err.message }], seconds: 0 };
  }
  const turns = turnsOf(scenario);
  const turnFacts = [];
  const { parsed: perTurn, outs, stdout, last: run } = await runTurns({ turns, budget, runTurn: async (t) => {
    const r = await runClaude(scenario, dest, t.budget, t.first && invoke, path.dirname(runDir), bwrap && { bin: bwrap, runDir }, t);
    turnFacts.push(collectFacts(dest, initialSha, turns[turnFacts.length].assertions ?? []));
    return r;
  } });
  // Beside the fixture, not inside it, so the stream never shows up in its git status.
  const stream = keep ? path.join(runDir, `${scenario.id}${nth}.stream.jsonl`) : undefined;
  if (stream) fs.writeFileSync(stream, stdout);
  const turnCost = perTurn.reduce((n, p) => n + (Number(p.result.total_cost_usd) || 0), 0);
  const dead = perTurn.at(-1).apiError;
  if (dead) throw new ApiStop(dead, { id: scenario.id, cost: turnCost });
  const facts = collectFacts(dest, initialSha, scenario.assertions);
  const scored = scoreAttempt({ scenario, perTurn, facts, turnFacts, run, timeoutS: RUN_TIMEOUT_S });
  // The verdict cache sits beside the replay, so --rescore finds it without calling the model.
  const cacheFile = judgeCachePath(replayPath(path.join(evalsDir, 'streams', path.basename(runDir)), scenario.id, nth));
  const judge = meteredJudgeCall();
  const onError = (err) => {
    if (err.apiError) throw new ApiStop('judge call: ' + err.apiError, { id: scenario.id, cost: turnCost + judge.spent });
    console.error('judge failed for ' + scenario.id + ' attempt ' + nth + ': ' + err.message);
  };
  const { parsed, results, pass } = await judgeAttempt(scored, facts, { cacheFile, call: judge.call, allowCall: !scored.results.some((r) => r.type === 'run'), onError });
  const spawnError = run.spawnError && { code: run.spawnError.code, message: run.spawnError.message };
  keepReplay(evalsDir, path.basename(runDir), scenario.id, nth, { streams: outs, facts, turnFacts, run: { timedOut: run.timedOut, spawnError, status: run.status, timeoutS: RUN_TIMEOUT_S } });
  const failed = stream || pass ? undefined : keepFailedStream(evalsDir, path.basename(runDir), scenario.id, nth, stdout);
  return {
    ...base,
    pass,
    results,
    turns: parsed.result.num_turns,
    // Unknown, not zero: a run killed before its result event may have spent up to its ceiling.
    // The judge's spend is folded into cost, not kept apart, so the --budget-usd check, the total
    // cost line and the per-scenario sum all count it; such a run never calls the judge.
    cost: run.timedOut && parsed.result.subtype == null ? null : (Number(parsed.result.total_cost_usd) || 0) + judge.spent,
    timed_out: run.timedOut,
    usage: parsed.result.usage,
    model_id: initModel(parsed.events),
    permission_denials: deniedToolNames(parsed.events),
    seconds: Math.round((Date.now() - started) / 100) / 10,
    ...(stream ? { stream, fixture: dest } : failed ? { stream: failed } : {}),
  };
}

function readBaseline(file) {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new UsageError(`cannot read baseline ${file}: ${err.message}`);
  }
  return baselineMap(data);
}

async function main(argv) {
  const opts = parseArgs(argv, ROOT);
  let scenarios = loadScenarios(opts.scenarios);
  const allScenarios = scenarios;
  if (opts.only) {
    const known = new Set(scenarios.map((s) => s.id));
    const unknown = opts.only.filter((id) => !known.has(id));
    if (unknown.length) throw new UsageError(`unknown scenario id: ${unknown.join(', ')}`);
    const wanted = new Set(opts.only);
    scenarios = scenarios.filter((s) => wanted.has(s.id));
  }
  if (opts.list) {
    for (const s of scenarios) console.log(`${s.id}  ${s.behaviour ?? ''}`);
    return 0;
  }
  if (opts.judge && !opts.rescore) throw new UsageError('--judge goes with --rescore; a run always calls the judge');
  if (opts.rescore) {
    const judge = meteredJudgeCall();
    const code = await rescoreRun(opts.rescore, allScenarios, path.join(path.dirname(opts.scenarios), 'fixtures'), opts.only, { judge: opts.judge, call: judge.call });
    if (opts.judge) console.log(judgeCostLine(judge.spent));
    return code;
  }
  const { root: scratch, error } = scratchRoot();
  if (error) throw new UsageError(error);
  const invokeOf = (s) => (opts.noInvoke ? false : s.invoke ?? DEFAULT_INVOKE);
  const baseline = opts.baseline ? readBaseline(opts.baseline) : null;
  PAIRING = { model: opts.model, advisor: opts.advisor };
  const fixturesDir = path.join(path.dirname(opts.scenarios), 'fixtures');
  const shas = new Map(scenarios.map((s) => [s.id, scenarioFingerprint(s, fixturesDir)]));
  // A baseline entry from another version of the scenario says nothing about this one.
  const stale = baseline ? staleIds(baseline, shas) : [];
  for (const id of stale) baseline.delete(id);
  const mismatch = baseline && (invokeMismatch(baseline, scenarios, invokeOf) || pairingMismatch(baseline, scenarios, PAIRING));
  if (mismatch) throw new UsageError(mismatch);
  const date = localDate();
  const commit = (spawnSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).stdout ?? '').trim();
  const runId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}`;
  const runDir = path.join(scratch, runId);
  const out = opts.out ?? path.join(ROOT, 'docs', 'code-plan', 'evals', `${date}-${commit.slice(0, 7) || 'nocommit'}.json`);
  const width = Math.max(...scenarios.map((s) => s.id.length), 2);
  let bwrap = opts.noSandbox ? null : process.env.EVAL_BWRAP || '/usr/bin/bwrap';
  if (bwrap && !fs.existsSync(bwrap)) {
    console.error(`warning: bwrap not found at ${bwrap}; running claude without the OS sandbox`);
    bwrap = null;
  }

  const done = [];
  let spent = 0;
  let modelChecked = !baseline;
  try {
    for (const [index, s] of scenarios.entries()) {
      if (spent >= opts.budget) {
        done.push({ id: s.id, scenario_sha: shas.get(s.id), invoke: invokeOf(s), pass: false, skipped: true, attempts: 0, passes: 0, pass_rate: null, results: [], turns: null, cost: 0, usage: null, permission_denials: [], seconds: 0 });
      } else {
        const before = baseline?.get(s.id);
        // A flaky scenario's majority flips by chance, so it always gets the full five runs its pass rate rule needs.
        const repeat = before?.flaky
          ? { repeat: FLAKY_ATTEMPTS, confirmFlips: 0, fullRun: true }
          : { repeat: opts.repeat, confirmFlips: opts.confirmFlips, fullRun: opts.noEarlyStop };
        // A full ceiling per attempt, so a confirmation never stops undecided.
        const record = await runRepeated(async (attempt) => {
          const cap = ceiling(opts.budget - spent);
          const r = await runScenario(s, fixturesDir, runDir, cap, invokeOf(s), opts.keep, index, bwrap, attempt, path.dirname(out));
          spent += r.cost ?? cap;
          if (!modelChecked && r.model_id) {
            modelChecked = true;
            const { refuse, warn } = checkModelIds(baseline, scenarios, r.model_id);
            if (warn) console.error(`warning: ${warn}`);
            if (refuse) throw new UsageError(`${refuse} (stopped after $${spent.toFixed(2)})`);
          }
          return r;
        }, { ...repeat, expected: before?.pass, canRun: () => opts.budget - spent >= RUN_CEILING_USD });
        done.push({ ...record, scenario_sha: shas.get(s.id), ...(before?.flaky ? { flaky: true } : {}) });
      }
      console.log(line(done[done.length - 1], width));
    }
  } catch (err) {
    if (!(err instanceof ApiStop)) throw err;
    console.error(`stopped at scenario ${err.id}: ${err.message}`);
    console.error(`${done.length} of ${scenarios.length} scenarios finished, $${(spent + err.cost).toFixed(2)} spent; no report written to ${out}`);
    return 3;
  } finally {
    if (opts.keep) {
      dropCredentials(runDir);
      console.log(`kept fixtures in ${runDir} (credential copy removed)`);
    } else fs.rmSync(runDir, { recursive: true, force: true });
  }
  // Replay files land in streams/ with or without --keep, so the cap applies to both.
  pruneStreamRuns(path.join(path.dirname(out), 'streams'));

  const { passed, skipped, unconfirmed } = printSummary(done, spent);

  writeReport(out, { runId, commit, date, scenarios: done });
  const regressed = baseline ? printComparison(baseline, done) : false;
  printStale(stale);
  return runExitCode({ passed, total: done.length, regressed, skipped: skipped + unconfirmed, baseline: Boolean(baseline) });
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (err) {
  if (err instanceof UsageError) {
    console.error(`${err.message}\n${USAGE}`);
    process.exitCode = 2;
  } else {
    console.error(err?.stack ?? String(err));
    process.exitCode = 1;
  }
}
