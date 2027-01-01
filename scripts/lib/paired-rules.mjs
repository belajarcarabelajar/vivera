// scripts/lib/paired-rules.mjs
//
// The locked rules of a paired test (scripts/paired-run.mjs): model, caps, analysis and a hash of
// every task, committed before the first run so none of it can change once a result is known.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { RefusedError } from './eval-hooks.mjs';
import { gitText } from './git.mjs';

const ARMS = ['plain', 'vivera'];
const TASKS_REL = 'evals/paired';
const RULES_REL = `${TASKS_REL}/RULES.json`;
const RESULTS_REL = 'docs/code-plan/evals/paired';

/** One hash over files and folders. Links are followed: skills/vivera reaches its files through them. */
export function treeHash(...roots) {
  const h = createHash('sha256');
  const add = (p, rel) => {
    if (fs.statSync(p).isDirectory()) return fs.readdirSync(p).sort().forEach((name) => add(path.join(p, name), `${rel}/${name}`));
    const body = fs.readFileSync(p);
    h.update(`${rel}\0${body.length}\0`);
    h.update(body);
  };
  for (const r of roots) add(r, path.basename(r));
  return h.digest('hex');
}

export const hiddenTests = (taskDir) => fs.readdirSync(path.join(taskDir, 'hidden')).filter((f) => f.endsWith('.test.mjs')).sort();
const isNames = (list) => Array.isArray(list) && list.length > 0 && list.every((n) => typeof n === 'string' && n !== '');

function readLocked(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new RefusedError(`${file} cannot be read: ${err.message}`);
  }
}

function readPairedTask(root, id) {
  const dir = path.join(root, TASKS_REL, id);
  const bad = (why) => new RefusedError(`task ${id}: ${why}`);
  const task = readLocked(path.join(dir, 'task.json'));
  if (task?.id !== id) throw bad('the id in task.json differs from the folder name');
  if (typeof task.prompt !== 'string' || !task.prompt.trim()) throw bad('prompt must be text');
  if (!isNames(task.core) || !isNames(task.edge)) throw bad('core and edge must each name at least one hidden test');
  for (const d of ['start', 'hidden']) if (!fs.existsSync(path.join(dir, d))) throw bad(`${d}/ is missing`);
  if (!hiddenTests(dir).length) throw bad('hidden/ holds no *.test.mjs file');
  // Project settings could run hooks or load a skill in both arms; hidden/ would be overwritten when scoring.
  for (const f of ['.claude', '.mcp.json', 'hidden']) if (fs.existsSync(path.join(dir, 'start', f))) throw bad(`start/${f} is not allowed`);
  return { ...task, dir, sha: treeHash(path.join(dir, 'task.json'), path.join(dir, 'start'), path.join(dir, 'hidden')) };
}

function assertRules(r) {
  const need = (ok, why) => { if (!ok) throw new RefusedError(`rules: ${why}`); };
  need(typeof r?.model === 'string' && r.model, 'model must be a model id');
  need(Number.isInteger(r.repeats) && r.repeats > 0, 'repeats must be a whole number, at least 1');
  need(r.per_run_usd >= 0.01 && r.total_usd > 0 && Number.isFinite(r.total_usd), 'per-run-usd and total-usd must be positive numbers');
  need(JSON.stringify(r.arms) === JSON.stringify(ARMS) && r.primary === 'solved' && r.interval === 't-95', 'arms, primary or interval differ from what this harness measures');
  need(Object.keys(r.tasks ?? {}).length, `no task found under ${TASKS_REL}`);
}

function refuseOtherResults(root, hash) {
  const dir = path.join(root, RESULTS_REL);
  const other = fs.existsSync(dir) ? fs.readdirSync(dir).filter((d) => d !== hash && fs.existsSync(path.join(dir, d, 'results.jsonl'))) : [];
  if (other.length) throw new RefusedError(`results from other rules exist in ${RESULTS_REL}/${other[0]}; rules are not changed once results are known. For a new test, archive that folder elsewhere first`);
}

export function lockRules(root, { model, repeats, perRunUsd, totalUsd }) {
  const dir = path.join(root, TASKS_REL);
  const ids = fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort() : [];
  const rules = {
    model, repeats, arms: ARMS, per_run_usd: perRunUsd, total_usd: totalUsd, primary: 'solved', interval: 't-95',
    tasks: Object.fromEntries(ids.map((id) => [id, readPairedTask(root, id).sha])),
  };
  assertRules(rules);
  fs.writeFileSync(path.join(root, RULES_REL), `${JSON.stringify(rules, null, 2)}\n`);
  return { file: RULES_REL, tasks: ids.length };
}

export function loadRules(root) {
  const file = path.join(root, RULES_REL);
  if (!fs.existsSync(file)) throw new RefusedError(`${RULES_REL} is absent; write it with --lock, then commit it`);
  const rules = readLocked(file);
  assertRules(rules);
  const hash = createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 16);
  return { rules, hash, outDir: path.join(root, RESULTS_REL, hash), tasks: Object.keys(rules.tasks).map((id) => readPairedTask(root, id)) };
}

/** Refuses unless the rules on disk are the committed ones and every task still has its locked hash. */
export function checkLocked(root, { rules, hash, tasks }) {
  if (gitText(root, ['status', '--porcelain', '--ignored', '--', RULES_REL])) throw new RefusedError(`${RULES_REL} is not committed, or changed since its commit`);
  const changed = tasks.find((t) => t.sha !== rules.tasks[t.id]);
  if (changed) throw new RefusedError(`task ${changed.id} changed after the rules were locked`);
  refuseOtherResults(root, hash);
}

/** Every pair to run, round by round, so a run stopped early still covers all tasks evenly. */
export function plannedPairs({ rules, tasks }) {
  return Array.from({ length: rules.repeats }, (_, r) => tasks.map((task, i) => ({
    task, repeat: r + 1, arms: (i + r) % 2 ? [...rules.arms].reverse() : rules.arms,
  }))).flat();
}
