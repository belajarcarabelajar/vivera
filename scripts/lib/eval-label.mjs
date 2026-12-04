// scripts/lib/eval-label.mjs
//
// Owner labels on saved eval attempts (bun scripts/eval-label.mjs, evals/LABELS.md). A
// label pairs the owner's verdict with the scorer's on one replay file, keyed by the
// replay's sha256. Replays are scored exactly as scripts/lib/eval-rescore.mjs does, so a
// label compares the owner with the runner's own scorer. The labelled replay is copied
// beside the labels file, out of reach of the streams/ pruning.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseStream } from '../eval-score.mjs';
import { scoreAttempt } from './eval-attempt.mjs';
import { defaultJudgeCall, judgeAttempt, judgeAttemptFromCache, judgeCachePath } from './eval-judge.mjs';
import { UsageError } from './eval-args.mjs';
import { scenarioFingerprint } from './eval-fingerprint.mjs';
import { wilson } from './eval-stats.mjs';
import { turnsOf } from './eval-turns.mjs';

const LINE_CHARS = 120;
const REPLAY = /\.replay\.json$/;

export function loadScenarioDir(dir) {
  if (!fs.existsSync(dir)) throw new UsageError(`scenario directory not found: ${dir}`);
  return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    } catch (err) {
      throw new UsageError(`${f}: ${err.message}`);
    }
  });
}

// dirs: one scenario dir or a list of them. Each scenario keeps its own dir's ../fixtures,
// held in a map so the scenario object, and so its fingerprint, stays as read.
export function loadScenarios(dirs) {
  const list = [];
  const fixtures = new Map();
  const seen = new Map();
  for (const dir of [dirs].flat()) {
    const fix = path.join(path.dirname(path.resolve(dir)), 'fixtures');
    for (const s of loadScenarioDir(dir)) {
      if (seen.has(s.id)) throw new UsageError(`duplicate scenario id ${s.id} in ${seen.get(s.id)} and ${dir}`);
      seen.set(s.id, dir);
      fixtures.set(s, fix);
      list.push(s);
    }
  }
  return { list, fingerprint: (s) => scenarioFingerprint(s, fixtures.get(s)) };
}

// <id><nth>.replay.json with nth '' for attempt 1 and '-2', '-3' after: the longest id wins,
// so "find-bug-2" is attempt 2 of find-bug even when a scenario "find" exists.
export function resolveReplay(file, scenarios) {
  const stem = path.basename(file).replace(REPLAY, '');
  const ids = scenarios.map((s) => String(s.id)).sort((a, b) => b.length - a.length);
  for (const id of ids) {
    if (!stem.startsWith(id)) continue;
    const rest = stem.slice(id.length);
    if (rest === '') return { scenario: scenarios.find((s) => s.id === id), attempt: 1 };
    const m = /^-(\d+)$/.exec(rest);
    if (m && Number(m[1]) >= 2) return { scenario: scenarios.find((s) => s.id === id), attempt: Number(m[1]) };
  }
  return null;
}

function readReplay(file) {
  let bytes;
  try {
    bytes = fs.readFileSync(file);
  } catch (err) {
    throw new UsageError(`cannot read replay ${file}: ${err.message}`);
  }
  let data;
  try {
    data = JSON.parse(bytes.toString('utf8'));
  } catch (err) {
    throw new UsageError(`cannot read replay ${file}: ${err.message}`);
  }
  if (!Array.isArray(data?.streams)) throw new UsageError(`cannot read replay ${file}: no streams`);
  if (Object.hasOwn(data, 'run') && (data.run === null || typeof data.run !== 'object')) throw new UsageError(`cannot read replay ${file}: run is not an object`);
  return { data, bytes, sha: createHash('sha256').update(bytes).digest('hex') };
}

// cacheFile: the replay's judge cache; judge verdicts come from it only, a miss stays pending.
export function scoreReplay(data, scenario, cacheFile = null) {
  const perTurn = data.streams.map((s) => parseStream(s));
  const raw = scoreAttempt({ scenario, perTurn, facts: data.facts, turnFacts: data.turnFacts, run: Object.hasOwn(data, 'run') ? data.run : {}, timeoutS: data.run?.timeoutS ?? 300 });
  const scored = cacheFile ? judgeAttemptFromCache(raw, data.facts, cacheFile) : raw;
  return { ...scored, perTurn };
}

function open(file, scenariosDir) {
  const replay = readReplay(file);
  const scenarios = loadScenarios(scenariosDir);
  const hit = resolveReplay(file, scenarios.list);
  if (!hit) throw new UsageError(`no scenario in ${[scenariosDir].flat().join(', ')} matches ${path.basename(file)}`);
  return { ...replay, ...hit, fingerprint: scenarios.fingerprint };
}

const clip = (s, n = LINE_CHARS) => (s.length > n ? `${s.slice(0, n - 3)}...` : s);
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

function shortInput(input) {
  for (const k of ['command', 'file_path', 'path', 'pattern', 'skill', 'description', 'url', 'query']) {
    if (typeof input?.[k] === 'string') return input[k];
  }
  return JSON.stringify(input ?? {});
}

// blind: leave out the scorer verdict and the assertion results, so the owner judges first.
export function showLines(file, scenariosDir, { blind = false } = {}) {
  const { data, scenario, attempt } = open(file, scenariosDir);
  const scored = scoreReplay(data, scenario, judgeCachePath(file));
  const turns = turnsOf(scenario);
  const lines = [`scenario: ${scenario.id} (attempt ${attempt})`];
  if (!blind) lines.push(`scorer: ${scored.pass ? 'PASS' : 'FAIL'}`);
  turns.forEach((t, i) => {
    const tag = turns.length > 1 ? `turn ${i + 1} ` : '';
    lines.push('', `${tag}prompt:`, String(t.prompt ?? ''), '', `${tag}tool calls:`);
    const uses = scored.perTurn[i]?.toolUses ?? [];
    if (!uses.length) lines.push('  (none)');
    for (const u of uses) lines.push(clip(`  ${u.scope === 'sub' ? '[sub] ' : ''}${u.name} ${oneLine(shortInput(u.input))}`));
  });
  lines.push('', 'final message:', String(scored.parsed.final ?? ''));
  if (blind) return lines;
  lines.push('', 'assertions:');
  for (const r of scored.results) lines.push(`  ${r.pass ? 'PASS' : 'FAIL'} ${r.type}: ${r.detail}`);
  return lines;
}

function localDay(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function readLabels(labelsFile) {
  if (!fs.existsSync(labelsFile)) return [];
  const bySha = new Map();
  for (const line of fs.readFileSync(labelsFile, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    // Last one wins: delete first so the replaced record moves to the end.
    bySha.delete(rec.replay_sha256);
    bySha.set(rec.replay_sha256, rec);
  }
  return [...bySha.values()];
}

export const replayCopy = (labelsFile, sha) => path.join(path.dirname(labelsFile), 'replays', `${sha}.replay.json`);

// verdict: 'pass' or 'fail'; now gives the date of the label; scenariosDir: a dir or a list of dirs.
export function setLabel({ replay, verdict, reason, labelsFile, scenariosDir, now = () => new Date() }) {
  if (verdict !== 'pass' && verdict !== 'fail') throw new UsageError(`verdict must be pass or fail, got ${verdict}`);
  if (!oneLine(reason)) throw new UsageError('set needs --reason <text>');
  const { data, bytes, sha, scenario, attempt, fingerprint } = open(replay, scenariosDir);
  const rec = {
    replay_sha256: sha,
    scenario_id: scenario.id,
    attempt,
    scenario_sha: fingerprint(scenario),
    scorer_pass: scoreReplay(data, scenario, judgeCachePath(replay)).pass,
    owner_pass: verdict === 'pass',
    reason: oneLine(reason),
    date: localDay(now()),
  };
  const copy = replayCopy(labelsFile, sha);
  fs.mkdirSync(path.dirname(copy), { recursive: true });
  fs.writeFileSync(copy, bytes);
  if (fs.existsSync(judgeCachePath(replay))) fs.copyFileSync(judgeCachePath(replay), judgeCachePath(copy));
  // Lines that do not parse are kept verbatim where they stand; only an earlier label of this replay goes.
  const old = fs.existsSync(labelsFile) ? fs.readFileSync(labelsFile, 'utf8').split('\n').filter((l) => l.trim()) : [];
  const kept = old.filter((l) => {
    try {
      return JSON.parse(l)?.replay_sha256 !== sha;
    } catch {
      return true;
    }
  });
  fs.writeFileSync(labelsFile, [...kept, JSON.stringify(rec)].map((l) => `${l}\n`).join(''));
  return rec;
}

function group(map, key, line) {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(line);
}

// A label counts only while its scenario, fixture and copied replay are as they were.
function labelState(rec, scenarios, fingerprint, labelsFile) {
  const scenario = scenarios.get(rec.scenario_id);
  if (!scenario) return { stale: 'scenario gone' };
  if (fingerprint(scenario) !== rec.scenario_sha) return { stale: 'scenario changed since the label' };
  let replay;
  try {
    replay = readReplay(replayCopy(labelsFile, rec.replay_sha256));
  } catch {
    return { unreadable: true };
  }
  if (replay.sha !== rec.replay_sha256) return { stale: 'copied replay changed' };
  return { scenario, replay };
}

/**
 * Fills the judge cache beside each current label's copied replay, calling the model on a miss.
 * Returns a Map of replay_sha256 to the failure messages; pass it to labelReport as judgeFailures,
 * since a failed call or a malformed answer is never cached.
 */
export async function judgeLabels({ labelsFile, scenariosDir, call = defaultJudgeCall }) {
  const loaded = loadScenarios(scenariosDir);
  const scenarios = new Map(loaded.list.map((s) => [s.id, s]));
  const failures = new Map();
  for (const rec of readLabels(labelsFile)) {
    const { scenario, replay } = labelState(rec, scenarios, loaded.fingerprint, labelsFile);
    if (!replay) continue;
    const cacheFile = judgeCachePath(replayCopy(labelsFile, rec.replay_sha256));
    const onError = (err) => {
      console.error('judge failed for ' + rec.scenario_id + ' attempt ' + rec.attempt + ': ' + err.message);
      failures.set(rec.replay_sha256, [...(failures.get(rec.replay_sha256) ?? []), err.message]);
    };
    await judgeAttempt(scoreReplay(replay.data, scenario), replay.data.facts, { cacheFile, call, allowCall: true, onError });
  }
  return failures;
}

const ci = (k, n) => {
  const w = wilson(k, n);
  return k + '/' + n + ' (95% CI ' + w.low.toFixed(2) + '-' + w.high.toFixed(2) + ')';
};

// Each still-pending judge result takes the next failure message, in the order the judge was asked.
function withJudgeFailures(scored, messages) {
  if (!messages?.length) return scored;
  const left = [...messages];
  const results = scored.results.map((r) => {
    if (r.type !== 'judge' || !r.pending || !left.length) return r;
    const m = left.shift();
    return { type: 'judge', pass: false, judgeFailed: m, detail: 'judge failed: ' + m };
  });
  return { ...scored, results, pass: results.every((r) => r.pass) };
}

// Positive is pass: TPR is the share of owner passes the judge passed, TNR of owner fails it failed.
function judgeLines(j) {
  const n = j.tp + j.fn + j.tn + j.fp;
  const pending = j.pending ? j.pending + ' label(s) pending (report --judge calls the model)' : '';
  const failed = j.failed.length ? ['judge: ' + j.failed.length + ' label(s) failed to judge (not cached; the next --judge asks again)', ...j.failed] : [];
  if (!n) return [...(pending ? ['judge: ' + pending] : []), ...failed];
  return ['judge: TPR ' + ci(j.tp, j.tp + j.fn) + ', TNR ' + ci(j.tn, j.tn + j.fp) + ' over ' + n + ' label(s)' + (pending ? '; ' + pending : ''), ...failed];
}

// Each current label is re-scored from its copied replay with today's scenario and scorer;
// judge verdicts come from the cache beside the copy.
// judgeFailures: what judgeLabels returned in this process; it turns those pending verdicts into failures.
export function labelReport({ labelsFile, scenariosDir, min = 0, maxFalsePass = Infinity, judgeFailures = new Map() }) {
  const labels = readLabels(labelsFile);
  const loaded = loadScenarios(scenariosDir);
  const scenarios = new Map(loaded.list.map((s) => [s.id, s]));
  const stale = [];
  const unreadable = [];
  const falsePass = new Map();
  const falseFail = new Map();
  const judge = { tp: 0, fn: 0, tn: 0, fp: 0, pending: 0, failed: [] };
  let current = 0;
  let nFalsePass = 0;
  let nFalseFail = 0;
  for (const rec of labels) {
    const name = rec.scenario_id + ' attempt ' + rec.attempt;
    const state = labelState(rec, scenarios, loaded.fingerprint, labelsFile);
    if (state.stale) {
      stale.push('stale: ' + name + ' (' + state.stale + ')');
      continue;
    }
    if (state.unreadable) {
      unreadable.push('unreadable: ' + name + ' (copied replay missing or unreadable)');
      continue;
    }
    current += 1;
    const scored = withJudgeFailures(scoreReplay(state.replay.data, state.scenario, judgeCachePath(replayCopy(labelsFile, rec.replay_sha256))), judgeFailures.get(rec.replay_sha256));
    if (scored.pass && !rec.owner_pass) {
      nFalsePass += 1;
      group(falsePass, rec.scenario_id, '    attempt ' + rec.attempt + ': ' + rec.reason);
    } else if (!scored.pass && rec.owner_pass) {
      // A judge that failed to answer is an infrastructure fault, not the scorer disagreeing with the owner.
      const wrong = scored.results.filter((x) => !x.pass && !x.judgeFailed);
      if (wrong.length) nFalseFail += 1;
      for (const r of wrong) group(falseFail, r.type, '    ' + name + ': ' + r.detail + ' (owner: ' + rec.reason + ')');
    }
    const judged = scored.results.filter((r) => r.type === 'judge');
    if (!judged.length) continue;
    if (judged.some((r) => r.judgeFailed)) judge.failed.push(...judged.filter((r) => r.judgeFailed).map((r) => '  ' + name + ': ' + r.judgeFailed));
    else if (judged.some((r) => r.pending)) judge.pending += 1;
    else if (judged.every((r) => r.pass)) judge[rec.owner_pass ? 'tp' : 'fp'] += 1;
    else judge[rec.owner_pass ? 'fn' : 'tn'] += 1;
  }
  const lines = ['labels ' + labels.length + ', current ' + current + ', stale ' + stale.length + (unreadable.length ? ', unreadable ' + unreadable.length : '')];
  lines.push('false passes: ' + nFalsePass);
  for (const [id, items] of falsePass) lines.push('  ' + id + ' (' + items.length + ')', ...items);
  lines.push('false fails: ' + nFalseFail);
  for (const [type, items] of falseFail) lines.push('  ' + type + ' (' + items.length + ')', ...items);
  lines.push(...judgeLines(judge));
  if (stale.length || unreadable.length) lines.push('not counted:', ...stale.map((s) => '  ' + s), ...unreadable.map((s) => '  ' + s));
  const problems = [];
  if (current < min) problems.push(current + ' current label(s), need at least ' + min);
  if (nFalsePass > maxFalsePass) problems.push(nFalsePass + ' false pass(es), allowed ' + maxFalsePass);
  lines.push(...problems.map((p) => 'FAIL: ' + p));
  return { lines, code: problems.length ? 1 : 0, current, falsePasses: nFalsePass, falseFails: nFalseFail, stale: stale.length, judge };
}
