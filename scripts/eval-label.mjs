#!/usr/bin/env bun
// scripts/eval-label.mjs
//
// Owner labels on saved eval attempts; see evals/LABELS.md.
//
//   bun scripts/eval-label.mjs show <replay> [--blind] [--scenarios <dir>]
//   bun scripts/eval-label.mjs set <replay> pass|fail --reason <text> [--labels <jsonl>] [--scenarios <dir>]
//   bun scripts/eval-label.mjs report [--labels <jsonl>] [--scenarios <dir>] [--min N] [--max-false-pass K] [--judge]
//
// report reads judge verdicts from the cache beside each copied replay; --judge calls the
// judge model on a cache miss first (scripts/lib/eval-judge.mjs).
//
// <replay> is a streams/<runId>/<id><nth>.replay.json file left by scripts/eval-run.mjs.
// --scenarios takes a comma-separated list of dirs, searched together; each scenario's
// fixtures are <its dir>/../fixtures. Defaults: --scenarios evals/scenarios,evals/variants,
// --labels docs/code-plan/evals/labels/labels.jsonl (all under the repository root; the
// labels dir is git-ignored).
//
// Exit: 0 ok, 1 report finding (fewer than N current labels, or more than K false
// passes), 2 usage error (unknown command or flag, unreadable replay, no matching scenario).

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UsageError } from './lib/eval-args.mjs';
import { judgeLabels, labelReport, setLabel, showLines } from './lib/eval-label.mjs';
import { judgeCostLine, meteredJudgeCall } from './lib/eval-judge.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const USAGE = 'usage: eval-label.mjs show <replay> [--blind] [--scenarios <dir>] | set <replay> pass|fail --reason <text> [--labels <jsonl>] [--scenarios <dir>] | report [--labels <jsonl>] [--scenarios <dir>] [--min N] [--max-false-pass K] [--judge]';
const FLAGS = { show: ['--scenarios', '--blind'], set: ['--scenarios', '--labels', '--reason'], report: ['--scenarios', '--labels', '--min', '--max-false-pass', '--judge'] };

function parse(argv) {
  const [cmd, ...rest] = argv;
  if (!FLAGS[cmd]) throw new UsageError(cmd ? `unknown command: ${cmd}` : 'no command');
  const flags = {};
  const pos = [];
  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i];
    if (!a.startsWith('--')) {
      pos.push(a);
      continue;
    }
    if (!FLAGS[cmd].includes(a)) throw new UsageError(`unknown flag for ${cmd}: ${a}`);
    if (a === '--blind' || a === '--judge') {
      flags[a.slice(2)] = true;
      continue;
    }
    if (i + 1 >= rest.length) throw new UsageError(`${a} needs a value`);
    flags[a.slice(2)] = rest[(i += 1)];
  }
  return { cmd, pos, flags };
}

function count(flags, name) {
  if (flags[name] == null) return undefined;
  const n = Number(flags[name]);
  if (!Number.isInteger(n) || n < 0) throw new UsageError(`--${name} needs a whole number, got ${flags[name]}`);
  return n;
}

async function main(argv) {
  const { cmd, pos, flags } = parse(argv);
  const scenariosDir = flags.scenarios == null
    ? [path.join(ROOT, 'evals', 'scenarios'), path.join(ROOT, 'evals', 'variants')]
    : flags.scenarios.split(',').filter(Boolean).map((d) => path.resolve(d));
  if (!scenariosDir.length) throw new UsageError('--scenarios needs at least one dir');
  const labelsFile = path.resolve(flags.labels ?? path.join(ROOT, 'docs', 'code-plan', 'evals', 'labels', 'labels.jsonl'));
  if (cmd === 'report') {
    if (pos.length) throw new UsageError(`report takes no arguments, got ${pos.join(' ')}`);
    const judge = meteredJudgeCall();
    const judgeFailures = flags.judge ? await judgeLabels({ labelsFile, scenariosDir, call: judge.call }) : new Map();
    const r = labelReport({ labelsFile, scenariosDir, min: count(flags, 'min') ?? 0, maxFalsePass: count(flags, 'max-false-pass') ?? Infinity, judgeFailures });
    for (const l of r.lines) console.log(l);
    if (flags.judge) console.log(judgeCostLine(judge.spent));
    return r.code;
  }
  const want = cmd === 'set' ? 2 : 1;
  if (pos.length !== want) throw new UsageError(`${cmd} needs ${cmd === 'set' ? '<replay> pass|fail' : '<replay>'}`);
  if (cmd === 'show') {
    for (const l of showLines(path.resolve(pos[0]), scenariosDir, { blind: flags.blind === true })) console.log(l);
    return 0;
  }
  const rec = setLabel({ replay: path.resolve(pos[0]), verdict: pos[1], reason: flags.reason, labelsFile, scenariosDir });
  console.log(`labelled ${rec.scenario_id} attempt ${rec.attempt}: owner ${rec.owner_pass ? 'pass' : 'fail'}, scorer ${rec.scorer_pass ? 'pass' : 'fail'} (${labelsFile})`);
  return 0;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (err) {
  if (!(err instanceof UsageError)) throw err;
  console.error(`eval-label: ${err.message}`);
  console.error(USAGE);
  process.exitCode = 2;
}
