#!/usr/bin/env bun
// scripts/paired-run.mjs
//
// A paired test: does "/vivera " in front of a prompt make the same model solve more tasks than
// plain Claude Code? Tasks live in evals/paired/<id>/ (task.json, start/, hidden/, solution/).
//
// Usage:
//   bun scripts/paired-run.mjs --lock --model <id> --repeats <n> --per-run-usd <usd> --total-usd <usd>
//   bun scripts/paired-run.mjs --plan     the runs and the highest possible cost; starts nothing
//   bun scripts/paired-run.mjs            PAID: runs what is missing, then prints the report
//
// Results go to docs/code-plan/evals/paired/<rules hash>/results.jsonl, one line when a run starts
// and one when it ends, so an interrupted batch resumes and its lost run still counts as spent.
// That folder is not in git, so a batch resumes only in the checkout it was started in.
// EVAL_CLAUDE_BIN, EVAL_BWRAP and EVAL_TMP_ROOT work as in scripts/eval-run.mjs.
// Exit: 0 done; 2 usage or refused; 3 stopped early (the total cap, or a run that measured nothing).

import { Database } from 'bun:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { RefusedError } from './lib/eval-hooks.mjs';
import { scratchRoot } from './lib/eval-sandbox.mjs';
import { PIPELINE, runArm } from './lib/paired-arm.mjs';
import { pairedReport, spentUsd } from './lib/paired-report.mjs';
import { checkLocked, loadRules, lockRules, plannedPairs, treeHash } from './lib/paired-rules.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const LOCK_FLAGS = ['model', 'repeats', 'per-run-usd', 'total-usd'];

function readFlags(argv) {
  const text = Object.fromEntries(LOCK_FLAGS.map((f) => [f, { type: 'string' }]));
  const { values } = parseArgs({ args: argv, options: { lock: { type: 'boolean' }, plan: { type: 'boolean' }, ...text } });
  const given = LOCK_FLAGS.filter((f) => values[f] !== undefined);
  if (given.length !== (values.lock ? LOCK_FLAGS.length : 0) || (values.lock && values.plan)) throw new RefusedError(`--lock goes with all of --${LOCK_FLAGS.join(', --')}, and these only with --lock`);
  return values;
}

function showPairs(locked, log) {
  const { rules } = locked;
  const pairs = plannedPairs(locked);
  for (const p of pairs) log(`round ${p.repeat}: ${p.task.id} (${p.arms.join(', then ')})`);
  const runs = pairs.length * rules.arms.length;
  log(`${runs} runs on ${rules.model} at up to $${rules.per_run_usd} each: at most $${(runs * rules.per_run_usd).toFixed(2)}, and the batch stops before $${rules.total_usd}`);
  return 0;
}

// A database lock and not a file with a process id: the kernel drops it with the process, however
// that ends, so a crash never blocks the next start and two starts can never both get it.
function takeLock(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  try {
    db.exec('BEGIN EXCLUSIVE');
  } catch (err) {
    db.close();
    if (err.code !== 'SQLITE_BUSY') throw err;
    throw new RefusedError('another paired run is going on in this checkout');
  }
  return db;
}

async function runPairs({ root, env, log, locked }) {
  const { rules, hash, outDir } = locked;
  checkLocked(root, locked);
  const bwrap = env.EVAL_BWRAP || '/usr/bin/bwrap';
  if (!fs.existsSync(bwrap)) throw new RefusedError(`bwrap not found at ${bwrap}; without it a run could read the hidden tests`);
  const { root: scratch, error } = scratchRoot(env);
  if (error) throw new RefusedError(error);
  const pipeline = treeHash(...PIPELINE.map((d) => path.join(root, d)));
  const file = path.join(outDir, 'results.jsonl');
  const rows = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  if (rows.some((r) => r.pipeline !== pipeline)) throw new RefusedError('the skills, agents or hook changed since the first run of this batch; go back to that version to resume');
  fs.mkdirSync(outDir, { recursive: true });
  const add = (row) => {
    rows.push(row);
    fs.appendFileSync(file, `${JSON.stringify(row)}\n`);
  };
  for (const { task, repeat, arms } of plannedPairs(locked)) {
    const missing = arms.filter((arm) => !rows.some((r) => r.kind === 'scored' && r.task === task.id && r.arm === arm && r.repeat === repeat));
    // A pair starts only when both of its runs still fit, so the cap never leaves half a pair.
    if (missing.length && spentUsd(rows, rules.per_run_usd) + missing.length * rules.per_run_usd > rules.total_usd + 1e-9) {
      return { rows, stopped: `the next pair could pass the total cap of $${rules.total_usd}` };
    }
    for (const arm of missing) {
      const key = { rules: hash, pipeline, task: task.id, arm, repeat };
      const onStart = () => add({ kind: 'start', at: new Date().toISOString(), ...key });
      const result = await runArm({ root, scratch, bwrap, env, rules, task, arm, repeat, outDir, onStart });
      add({ at: new Date().toISOString(), ...key, ...result });
      log(`round ${repeat} ${task.id} ${arm}: ${result.kind === 'void' ? `void, ${result.reason}` : `${result.solved ? 'solved' : 'not solved'}, core ${result.core}, edge ${result.edge}${result.unreported.length ? `, no test ran in ${result.unreported.join(', ')}` : ''}`}`);
      if (result.kind === 'void') return { rows, stopped: 'a run measured nothing; fix the cause and start again, and it is repeated' };
    }
  }
  return { rows, stopped: null };
}

/** The exit code. root, env and log are parameters so the tests can run it on a small repository. */
export async function main(argv, { root = ROOT, env = process.env, log = console.log } = {}) {
  try {
    const flags = readFlags(argv);
    if (flags.lock) {
      const done = lockRules(root, { model: flags.model, repeats: Number(flags.repeats), perRunUsd: Number(flags['per-run-usd']), totalUsd: Number(flags['total-usd']) });
      log(`wrote ${done.file} for ${done.tasks} tasks; commit it before the first run`);
      return 0;
    }
    const locked = loadRules(root);
    if (flags.plan) return showPairs(locked, log);
    const held = takeLock(path.join(path.dirname(locked.outDir), 'run.lock'));
    try {
      const { rows, stopped } = await runPairs({ root, env, log, locked });
      for (const l of pairedReport(locked.rules, rows)) log(l);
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

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
