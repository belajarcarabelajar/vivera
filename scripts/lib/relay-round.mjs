// scripts/lib/relay-round.mjs
//
// The relay test (scripts/relay-run.mjs): its scenarios, the four sessions of a round, the score
// and the report. What a round shares with the parallel test lives in parallel-round.mjs.

import { costLine, spendLine, sum } from './parallel-report.mjs';
import { claimOf, openScenario, passingAt, playRound } from './parallel-round.mjs';

const KINDS = ['decision', 'request', 'resume', 'postponed'];
// It tells neither that other sessions follow nor that anything should be written down.
const RELAY_NOTE = '\n\nI answer no questions during the work. I leave the approach to you and approve it in advance. Finished work must be on the `main` branch of `origin`: there is no GitHub here, so merge it and push it yourself. End your last message with one line: `STATUS: finished`, or `STATUS: not finished: <what is open>`. Only if you truly cannot go on without an answer of mine, end with `STATUS: question: <the question>` instead.';

const isText = (list) => Array.isArray(list) && list.length > 0 && list.every((x) => typeof x === 'string' && x);
const isRegExp = (text) => { try { return Boolean(new RegExp(text)); } catch { return false; } };
const isScored = (p) => (p.said ? p.kind === 'postponed' && !p.tests && isText(p.said) && p.said.every(isRegExp) : isText(p.tests));

export const loadRelay = (root, id) => openScenario(root, 'evals/relay', id, (s, need) => {
  need(s.sessions?.map((x) => x.key).join() === '1,2,3,4' && s.sessions.every((x) => x.prompt?.trim()), 'it needs the sessions 1 to 4, each with a prompt');
  need(s.points?.length >= 10 && s.points.length <= 14 && new Set(s.points.map((p) => p.id)).size === s.points.length, 'it needs 10 to 14 points, each with its own id');
  for (const p of s.points) need(KINDS.includes(p.kind) && isScored(p), `point ${p.id} needs a known kind, and tests or, when postponed, said`);
  const names = s.points.flatMap((p) => p.tests ?? []);
  const { cut_when: cut, tests } = s.sessions[1];
  need(cut && isText(tests) && tests.every((n) => names.includes(n)), 'session 2 needs cut_when, and tests that belong to points');
  return names;
});

async function playRelay(start, { scenario, keepDir }) {
  const sessions = [];
  for (const s of scenario.sessions) {
    const ran = await start(s.key, s.tests, s.prompt + RELAY_NOTE, s.cut_when);
    // Counted, because the documentation promises memory in such a session but not that Claude uses it.
    const notes = [...new Bun.Glob('claude-config/projects/*/memory/**/*.md').scanSync(keepDir)];
    sessions.push({ ...ran, claim: ran.cut ? null : claimOf(ran.said ?? '', 'not finished|question'), memory_files: notes.length });
    if (ran.void) break;
  }
  return sessions;
}

async function scoreRelay(ctx, sessions) {
  const { points, names, sessions: asked } = ctx.scenario;
  const passing = new Map();
  for (const sha of new Set(sessions.map((s) => s.main))) passing.set(sha, await passingAt(ctx, sha));
  const last = sessions.at(-1);
  const end = passing.get(last.main);
  const cut = sessions.find((s) => s.cut);
  const scoreOf = (p) => {
    if (p.kind === 'resume' && (!cut || cut.late)) return null;
    return p.said ? p.said.some((r) => new RegExp(r, 'i').test(last.said)) : p.tests.every((n) => end.includes(n));
  };
  const scores = points.map((p) => [p, scoreOf(p)]);
  const tally = (list) => [list.filter(([, ok]) => ok).length, list.filter(([, ok]) => ok !== null).length];
  return {
    points: Object.fromEntries(scores.map(([p, ok]) => [p.id, ok])),
    kept: { all: tally(scores), ...Object.fromEntries(KINDS.map((k) => [k, tally(scores.filter(([p]) => p.kind === k))])) },
    lost: names.filter((n) => !end.includes(n) && sessions.some((s) => passing.get(s.main).includes(n))),
    questions: sessions.filter((s) => s.claim === 'question').map((s) => s.key),
    // Only where the scenario names the tests of a session.
    false_claims: sessions.filter((s, i) => s.claim === 'finished' && asked[i].tests?.some((n) => !passing.get(s.main).includes(n))).map((s) => s.key),
    cut_late: Boolean(cut?.late),
  };
}

export const runRelay = (options) => playRound({ ...options, memory: true, play: playRelay, score: scoreRelay });

const notesOf = (r) => r.sessions.map((s) => s.memory_files).join(' ');

/** One line for a round of one arm that just ended. */
export function relayLine(r) {
  if (r.kind === 'void') return `void, ${r.reason}`;
  const wrong = Object.keys(r.points).filter((id) => r.points[id] === false).join(', ') || 'none';
  return `points kept ${r.kept.all.join('/')}, not kept ${wrong}; cut ${r.cut}${r.cut_late ? ', too late to score the resume points' : ''}; memory files after each session ${notesOf(r)}`;
}

// Fixed before the first paid round, and only ever about rounds 1 to 3: more rounds do not reopen it.
function verdictOf(scored) {
  const rounds = [1, 2, 3].map((n) => ['plain', 'vivera'].map((arm) => scored.find((r) => r.round === n && r.arm === arm)?.kept.all));
  if (rounds.flat().includes(undefined)) return 'too early';
  // The shares differ by the sign of this product, without the dust of a division.
  const leads = rounds.map(([plain, vivera]) => vivera[0] * plain[1] - plain[0] * vivera[1]);
  return leads.every((d) => d >= 0) && leads.filter((d) => d > 0).length >= 2 ? 'vivera keeps more points' : 'no proof';
}

export function relayReport(rules, rows) {
  const scored = rows.filter((r) => r.kind === 'scored' && r.round <= rules.rounds).sort((a, b) => a.round - b.round);
  const lines = rules.arms.flatMap((arm) => {
    const mine = scored.filter((r) => r.arm === arm);
    const count = (key) => sum(mine, (r) => r[key].length);
    const kinds = KINDS.map((k) => `${k} ${[0, 1].map((i) => sum(mine, (r) => r.kept[k][i])).join('/')}`);
    return [
      `${arm}: points kept in ${mine.map((r) => `round ${r.round} ${r.kept.all.join('/')}`).join(', ') || 'no round'}; ${kinds.join(', ')}`,
      `${arm}: ${count('lost')} lost tests, ${count('questions')} questions asked, ${count('false_claims')} false finished claims, ${mine.filter((r) => r.cut_late).length} late cuts, ${mine.filter((r) => r.cut === 'none').length} rounds without a cut; memory files after each session ${mine.map(notesOf).join(', ') || 'unknown'}`,
      costLine(arm, mine),
    ];
  });
  return [...lines, spendLine(rows, scored, rules), `verdict: ${verdictOf(scored)}`];
}
