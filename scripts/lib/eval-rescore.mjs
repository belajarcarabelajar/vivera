// scripts/lib/eval-rescore.mjs
//
// `bun scripts/eval-run.mjs --rescore <out.json>`: re-scores a saved run with today's
// scenarios and scorer, without starting claude. Every attempt of a run leaves
// streams/<runId>/<id><nth>.replay.json beside the out file (the stream of each turn, the
// facts collected from the fixture, how the process ended), and scoreAttempt scores it
// exactly as the runner did. A flip is a signal to triage (a tightened check, a fixed false
// pass, or a regression in the scorer), not a verdict. Facts hold only the files the
// assertions of that run named, so a new assertion on another path reads "not collected".
//
// Judge verdicts come from the <replay>.judge.json cache only; with --judge a cache miss
// calls the model first (scripts/lib/eval-judge.mjs).
//
// Exit: 0 no flip, 1 at least one flip, 2 usage error (from eval-run.mjs).

import fs from 'node:fs';
import path from 'node:path';
import { parseStream } from '../eval-score.mjs';
import { scoreAttempt } from './eval-attempt.mjs';
import { defaultJudgeCall, judgeAttempt, judgeAttemptFromCache, judgeCachePath } from './eval-judge.mjs';
import { UsageError } from './eval-args.mjs';
import { scenarioFingerprint } from './eval-fingerprint.mjs';
import { replayPath } from './eval-stats.mjs';

const verdict = (pass) => (pass ? 'PASS' : 'FAIL');
const attemptFiles = (streamsDir, rec) => Array.from({ length: rec.attempts ?? 1 }, (_, k) => replayPath(streamsDir, rec.id, k ? `-${k + 1}` : ''));

function scoreFile(f, scenario, timeoutS) {
  const r = JSON.parse(fs.readFileSync(f, 'utf8'));
  return { r, scored: scoreAttempt({ scenario, perTurn: r.streams.map((s) => parseStream(s)), facts: r.facts, turnFacts: r.turnFacts, run: r.run, timeoutS: r.run?.timeoutS ?? timeoutS }) };
}

// Fills the judge caches of every replay the report would re-score, calling the model on a miss.
async function judgeReplays({ report, scenarios, streamsDir, only, call }) {
  for (const rec of report.scenarios ?? []) {
    const scenario = scenarios.get(rec.id);
    if (rec.skipped || (only && !only.includes(rec.id)) || !scenario) continue;
    for (const f of attemptFiles(streamsDir, rec).filter((x) => fs.existsSync(x))) {
      const { r, scored } = scoreFile(f, scenario, 300);
      const onError = (err) => console.error('judge failed for ' + rec.id + ' (' + path.basename(f) + '): ' + err.message);
      await judgeAttempt(scored, r.facts, { cacheFile: judgeCachePath(f), call, allowCall: true, onError });
    }
  }
}

// report: a parsed out file; scenarios: Map of id to scenario; shaOf(scenario) gives today's fingerprint.
// only (from --only) limits the records re-scored; the others are skipped, not called gone.
export function rescoreReport({ report, scenarios, streamsDir, shaOf = () => null, timeoutS = 300, only = null }) {
  const lines = [];
  let flips = 0;
  for (const rec of report.scenarios ?? []) {
    if (rec.skipped || (only && !only.includes(rec.id))) continue;
    const scenario = scenarios.get(rec.id);
    if (!scenario) {
      lines.push(`gone: ${rec.id} (no such scenario now)`);
      continue;
    }
    const n = rec.attempts ?? 1;
    const files = attemptFiles(streamsDir, rec);
    if (!files.every((f) => fs.existsSync(f))) {
      lines.push(`no replay: ${rec.id} (an attempt has no replay file: run before replay files, a refused fixture, or pruned)`);
      continue;
    }
    const scored = files.map((f) => {
      const { r, scored: s } = scoreFile(f, scenario, timeoutS);
      return judgeAttemptFromCache(s, r.facts, judgeCachePath(f));
    });
    const passes = scored.filter((s) => s.pass).length;
    // The same majority as runRepeated: a tie is no pass.
    const pass = passes * 2 > n;
    const sha = shaOf(scenario);
    const note = rec.scenario_sha && sha && rec.scenario_sha !== sha ? ' (scenario changed since the run)' : '';
    if (pass === Boolean(rec.pass)) {
      lines.push(`${rec.id}  ${verdict(pass)} (${passes}/${n}), as saved${note}`);
      continue;
    }
    flips += 1;
    const failed = pass ? null : scored.find((s) => !s.pass).results.find((r) => !r.pass);
    const why = failed ? `; first failure: ${failed.type}: ${failed.detail}` : '';
    lines.push(`flip: ${rec.id} ${verdict(rec.pass)} -> ${verdict(pass)} (${passes}/${n})${why}${note}`);
  }
  return { lines, flips };
}

export async function rescoreRun(file, scenarios, fixturesDir, only = null, { judge = false, call = defaultJudgeCall } = {}) {
  let report;
  try {
    report = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new UsageError(`cannot read report ${file}: ${err.message}`);
  }
  const streamsDir = path.join(path.dirname(file), 'streams', String(report.runId ?? ''));
  const byId = new Map(scenarios.map((s) => [s.id, s]));
  if (judge) await judgeReplays({ report, scenarios: byId, streamsDir, only, call });
  const { lines, flips } = rescoreReport({
    report,
    scenarios: byId,
    streamsDir,
    shaOf: (s) => scenarioFingerprint(s, fixturesDir),
    only,
  });
  for (const l of lines) console.log(l);
  console.log(`${flips} flip(s) over ${lines.length} record(s) from ${streamsDir}`);
  return flips ? 1 : 0;
}
