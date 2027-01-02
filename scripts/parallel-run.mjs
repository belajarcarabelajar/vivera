#!/usr/bin/env bun
// scripts/parallel-run.mjs
//
// Several sessions in one repository at once, with and without Vivera: does their work reach main
// whole? Scenarios live in evals/parallel/<id>/ (scenario.json, start/, hidden/, solution/).
//
// Usage (PAID, unless --plan, which prints the runs and the highest possible cost and starts nothing):
//   bun scripts/parallel-run.mjs --scenario <id> --model <id> --rounds <n> --per-session-usd <usd> --total-usd <usd> [--plan]
//
// Results go to docs/code-plan/evals/parallel/<hash>/results.jsonl,
// one line when a round of an arm starts and one when it ends, so an interrupted batch resumes and
// its lost round still counts as spent. A raised --total-usd resumes too. The folder is not in git.
// EVAL_CLAUDE_BIN, EVAL_BWRAP and EVAL_TMP_ROOT work as in scripts/eval-run.mjs.
// Exit: 0 done; 2 usage or refused; 3 stopped early (the total cap, or a void round).

import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { RefusedError } from './lib/eval-hooks.mjs';
import { loginFile, scratchRoot } from './lib/eval-sandbox.mjs';
import { spentUsd } from './lib/paired-report.mjs';
import { parallelReport, roundLine } from './lib/parallel-report.mjs';
import { loadScenario, pipelineHash, runRound } from './lib/parallel-round.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const FLAGS = ['scenario', 'model', 'rounds', 'per-session-usd', 'total-usd'];
const ARMS = ['plain', 'vivera'];
const SESSIONS = 4;
const PARALLEL = {
  name: 'parallel', load: loadScenario, run: runRound, line: roundLine, report: parallelReport,
  // Two sessions of at most an hour each, one after the other.
  loginMinutes: 120,
};

function readRules(argv) {
  const text = Object.fromEntries(FLAGS.map((f) => [f, { type: 'string' }]));
  const { values } = parseArgs({ args: argv, options: { plan: { type: 'boolean' }, ...text } });
  const absent = FLAGS.filter((f) => !values[f]);
  if (absent.length) throw new RefusedError(`missing --${absent.join(', --')}`);
  const [rounds, perSession, total] = FLAGS.slice(2).map((f) => Number(values[f]));
  if (!Number.isInteger(rounds) || rounds < 1) throw new RefusedError('--rounds must be a whole number, at least 1');
  if (!(perSession >= 0.01 && total > 0 && Number.isFinite(total))) throw new RefusedError('--per-session-usd and --total-usd must be positive numbers');
  return { plan: values.plan, scenario: values.scenario, rules: { model: values.model, arms: ARMS, rounds, per_run_usd: perSession, per_round_usd: perSession * SESSIONS, total_usd: total } };
}

const armsOf = (round) => (round % 2 ? ARMS : [...ARMS].reverse());
const roundsOf = ({ rounds }) => Array.from({ length: rounds }, (_, i) => i + 1);

function showPlan(rules, log) {
  for (const round of roundsOf(rules)) log(`round ${round}: ${armsOf(round).join(', then ')}`);
  const runs = rules.rounds * ARMS.length * SESSIONS;
  log(`${runs} sessions on ${rules.model} at up to $${rules.per_run_usd} each: at most $${(runs * rules.per_run_usd).toFixed(2)}, and the batch stops before $${rules.total_usd}`);
  log('--total-usd counts only the money in one results folder; a change to the scenario, model, session cap, skills or harness starts a new one');
  return 0;
}

// As in paired-run.mjs: the kernel drops a database lock with the process, so a crash never blocks.
function holdLock(file, name) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  try {
    db.exec('BEGIN EXCLUSIVE');
    return db;
  } catch (err) {
    db.close();
    throw err.code === 'SQLITE_BUSY' ? new RefusedError(`another ${name} run is going on in this checkout`) : err;
  }
}

// Every session holds a copy of one login. A copy that refreshes its token could end the login of the
// owner, so a round starts only when nothing has to refresh. Only the expiry is read, never printed text.
export function checkLogin(env, minutes = PARALLEL.loginMinutes) {
  let ends;
  try { ends = JSON.parse(fs.readFileSync(loginFile(env), 'utf8')).claudeAiOauth.expiresAt; } catch {} // Refused below.
  if (!Number.isFinite(ends)) throw new RefusedError('the login file does not say when the Claude login ends; log in again and start again');
  const left = Math.floor((ends - Date.now()) / 60_000);
  if (left < minutes) throw new RefusedError(`the Claude login has ${Math.max(0, left)} minutes left and a round needs ${minutes}; renew it and start again`);
}

async function runRounds(kind, { results, root, env, log, rules, scenario, bwrap, scratch }) {
  const hash = createHash('sha256').update(JSON.stringify([scenario.sha, rules.model, rules.per_run_usd, pipelineHash(root, kind.harness)])).digest('hex').slice(0, 16);
  const outDir = path.join(results, hash);
  const file = path.join(outDir, 'results.jsonl');
  const rows = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  fs.mkdirSync(outDir, { recursive: true });
  const add = (row) => {
    rows.push(row);
    fs.appendFileSync(file, `${JSON.stringify(row)}\n`);
  };
  for (const round of roundsOf(rules)) {
    const missing = armsOf(round).filter((arm) => !rows.some((r) => r.kind === 'scored' && r.arm === arm && r.round === round));
    // A round starts only when both of its arms still fit, so the cap never leaves half a comparison.
    if (missing.length && spentUsd(rows, rules.per_round_usd) + missing.length * rules.per_round_usd > rules.total_usd + 1e-9) {
      return { rows, stopped: `the next round could pass the total cap of $${rules.total_usd}` };
    }
    for (const arm of missing) {
      checkLogin(env, kind.loginMinutes);
      const key = { scenario: scenario.id, model: rules.model, arm, round };
      const onStart = () => add({ kind: 'start', at: new Date().toISOString(), ...key });
      const result = await kind.run({ root, scratch, bwrap, env, rules, scenario, arm, round, outDir, onStart });
      add({ at: new Date().toISOString(), ...key, ...result });
      log(`round ${round} ${arm}: ${kind.line(result)}`);
      if (result.kind === 'void') return { rows, stopped: 'a session measured nothing; fix the cause and start again, and the round is repeated' };
    }
  }
  return { rows, stopped: null };
}

/**
 * Runs a batch of one kind of test and gives the exit code; relay-run.mjs has the other kind. root,
 * env and log are parameters so the tests can run it on a small repository.
 */
export async function runBatch(kind, argv, { root = ROOT, env = process.env, log = console.log } = {}) {
  try {
    const { plan, rules, ...flags } = readRules(argv);
    const scenario = kind.load(root, flags.scenario);
    if (plan) return showPlan(rules, log);
    const bwrap = env.EVAL_BWRAP || '/usr/bin/bwrap';
    if (!fs.existsSync(bwrap)) throw new RefusedError(`bwrap not found at ${bwrap}; without it a session could read the hidden tests`);
    const { root: scratch, error } = scratchRoot(env);
    if (error) throw new RefusedError(error);
    const results = path.join(root, 'docs/code-plan/evals', kind.name);
    const held = holdLock(path.join(results, 'run.lock'), kind.name);
    try {
      const { rows, stopped } = await runRounds(kind, { results, root, env, log, rules, scenario, bwrap, scratch });
      for (const l of kind.report(rules, rows)) log(l);
      if (stopped) log(`stopped early: ${stopped}`);
      return stopped ? 3 : 0;
    } finally {
      held.close();
    }
  } catch (err) {
    if (!(err instanceof RefusedError) && !String(err?.code).startsWith('ERR_PARSE_ARGS')) throw err;
    log(`refused: ${err.message}`);
    return 2;
  }
}

export const main = (argv, options) => runBatch(PARALLEL, argv, options);

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
