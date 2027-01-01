// scripts/lib/relay-round.test.mjs
//
// The parts of a relay round that need no session: the scenario, the report and its fixed verdict.

import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { PEEK } from './paired-arm.mjs';
import { prepareShared } from './parallel-round.mjs';
import { loadRelay, relayReport } from './relay-round.mjs';

const roots = [];
afterEach(() => {
  for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true });
});

function put(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

describe('a scenario is refused', () => {
  const load = (change) => {
    const root = fs.mkdtempSync('/tmp/relay-scenario-');
    roots.push(root);
    const dir = path.join(root, 'evals/relay/small');
    const s = {
      id: 'small', sessions: ['1', '2', '3', '4'].map((key) => ({ key, prompt: 'go' })),
      points: Array.from({ length: 10 }, (_, i) => ({ id: `p${i}`, kind: ['decision', 'request', 'resume', 'postponed'][i % 4], tests: [`t${i}`] })),
    };
    Object.assign(s.sessions[1], { tests: ['t1'], cut_when: { text: 'rental', files: 1 } });
    change(s, dir);
    put(path.join(dir, 'scenario.json'), JSON.stringify(s));
    put(path.join(dir, 'start/src/a.mjs'), '');
    put(path.join(dir, 'hidden/a.test.mjs'), '');
    for (const f of ['a', 'b']) put(path.join(dir, `solution/src/${f}.mjs`), '// rental');
    return () => loadRelay(root, 'small');
  };

  test('only when something is wrong: this one loads', () => {
    expect(load(() => {})().names).toHaveLength(10);
    expect(load((s) => { s.points[3] = { id: 'p3', kind: 'postponed', said: ['later'] }; })().names).toHaveLength(9);
  });
  for (const [name, change, why] of [
    ['with three sessions', (s) => { s.sessions.pop(); }, 'sessions 1 to 4'],
    ['without a prompt', (s) => { s.sessions[2].prompt = ' '; }, 'sessions 1 to 4'],
    ['when another session than 2 is cut', (s) => { s.sessions[2].cut_when = s.sessions[1].cut_when; delete s.sessions[1].cut_when; }, 'session 2 needs cut_when'],
    ['when session 2 has no tests', (s) => { delete s.sessions[1].tests; }, 'session 2 needs cut_when'],
    ['when a test of session 2 is in no point', (s) => { s.sessions[1].tests = ['other']; }, 'session 2 needs cut_when'],
    ['with two cuts', (s) => { s.sessions[3].cut_when = s.sessions[1].cut_when; }, 'exactly one session'],
    ['with nine points', (s) => { s.points.pop(); }, '10 to 14 points'],
    ['with fifteen points', (s) => { for (let i = 10; i < 15; i++) s.points.push({ id: `p${i}`, kind: 'request', tests: [`t${i}`] }); }, '10 to 14 points'],
    ['when two points have one id', (s) => { s.points[1].id = 'p0'; }, '10 to 14 points'],
    ['with an unknown kind', (s) => { s.points[0].kind = 'style'; }, 'point p0'],
    ['when a point has no tests', (s) => { s.points[0].tests = []; }, 'point p0'],
    ['when a point has tests and said', (s) => { s.points[3].said = ['x']; }, 'point p3'],
    ['when a request is scored by what was said', (s) => { s.points[1] = { id: 'p1', kind: 'request', said: ['x'] }; }, 'point p1'],
    ['when said is no regular expression', (s) => { s.points[3] = { id: 'p3', kind: 'postponed', said: ['('] }; }, 'point p3'],
    ['when a test is in two points', (s) => { s.points[0].tests = ['t2']; }, 'named twice'],
    ['when its start has the text', (s, dir) => put(path.join(dir, 'start/NOTES.md'), 'Rental'), 'already in start/'],
  ]) test(name, () => { expect(load(change)).toThrow(why); });
});

describe('the report', () => {
  const RULES = { arms: ['plain', 'vivera'], rounds: 3, per_round_usd: 8, total_usd: 100 };
  const row = (arm, round, all, rest = {}) => ({
    kind: 'scored', arm, round, cut: 'files', cut_late: false, lost: [], questions: [], false_claims: [], seconds: 1, cost: 1,
    kept: { all, decision: all, request: [0, 0], resume: [0, 0], postponed: [0, 0] }, sessions: [{ cost: 1, turns: 2, memory_files: 0 }, { cost: null, turns: null, memory_files: 2 }], ...rest,
  });
  const verdict = (...rounds) => relayReport(RULES, rounds.flatMap(([plain, vivera], i) => [row('plain', i + 1, plain), ...(vivera ? [row('vivera', i + 1, vivera)] : [])])).at(-1);

  for (const [name, rounds, want] of [
    ['two rounds', [[[1, 10], [9, 10]], [[1, 10], [9, 10]]], 'too early'],
    ['a third round with one arm', [[[1, 10], [9, 10]], [[1, 10], [9, 10]], [[1, 10]]], 'too early'],
    ['higher in all three', [[[5, 10], [6, 10]], [[5, 10], [6, 10]], [[5, 10], [6, 10]]], 'vivera keeps more points'],
    ['higher in two and equal in one', [[[5, 10], [6, 10]], [[5, 10], [5, 10]], [[5, 10], [6, 10]]], 'vivera keeps more points'],
    ['higher in two and lower in one', [[[5, 10], [9, 10]], [[6, 10], [5, 10]], [[5, 10], [9, 10]]], 'no proof'],
    ['higher in one only', [[[5, 10], [6, 10]], [[5, 10], [5, 10]], [[5, 10], [5, 10]]], 'no proof'],
    ['plain higher', [[[9, 10], [1, 10]], [[9, 10], [1, 10]], [[9, 10], [1, 10]]], 'no proof'],
    // 7 of 8 is a higher share than 8 of 10, and 4 of 5 the same.
    ['shares, not counts', [[[8, 10], [7, 8]], [[8, 10], [4, 5]], [[8, 10], [7, 8]]], 'vivera keeps more points'],
  ]) test(`${name}: ${want}`, () => { expect(verdict(...rounds)).toBe(`verdict: ${want}`); });

  test('more rounds than three do not change the verdict', () => {
    const rows = [1, 2, 3, 4].flatMap((n) => [row('plain', n, [n === 4 ? 9 : 5, 10]), row('vivera', n, [6, 10])]);
    expect(relayReport({ ...RULES, rounds: 4 }, rows).at(-1)).toBe('verdict: vivera keeps more points');
  });

  test('each arm has its points per round and kind, and its losses, cuts, notes and cost', () => {
    const late = row('plain', 2, [3, 4], { cut_late: true, lost: ['x', 'y'], questions: ['1'], false_claims: ['2'] });
    const lines = relayReport(RULES, [row('plain', 1, [5, 6]), late, { kind: 'void', arm: 'plain', round: 3, cost: 1 }, row('vivera', 1, [1, 2], { cut: 'none' })]);
    expect(lines).toEqual([
      'plain: points kept in round 1 5/6, round 2 3/4; decision 8/10, request 0/0, resume 0/0, postponed 0/0',
      'plain: 2 lost tests, 1 questions asked, 1 false finished claims, 1 late cuts, 0 rounds without a cut; memory files after each session 0 2, 0 2',
      'plain: $2.00 and 4 turns, without 2 sessions of unknown cost; 2 seconds',
      'vivera: points kept in round 1 1/2; decision 1/2, request 0/0, resume 0/0, postponed 0/0',
      'vivera: 0 lost tests, 0 questions asked, 0 false finished claims, 0 late cuts, 1 rounds without a cut; memory files after each session 0 2',
      'vivera: $1.00 and 2 turns, without 1 sessions of unknown cost; 1 seconds',
      'all spending $4.00 of $100 at most, with 1 void rounds and 0 with a session that looked for the scenario',
      'verdict: too early',
    ]);
  });
});

test('a session can neither look at the scenario unseen nor read how it is scored', () => {
  expect(PEEK.test('evals/relay/x/hidden')).toBe(true);
  const dir = fs.mkdtempSync('/tmp/relay-scripts-');
  roots.push(dir);
  put(path.join(dir, 'scenario/start/src/a.mjs'), '');
  const { tools } = prepareShared(path.resolve(import.meta.dirname, '../..'), { dir: path.join(dir, 'scenario') }, 'vivera', path.join(dir, 'repo'));
  expect(fs.existsSync(path.join(tools, 'pr-registry.mjs'))).toBe(true);
  expect(fs.readdirSync(tools, { recursive: true }).filter((f) => f.includes('relay'))).toEqual([]);
});
