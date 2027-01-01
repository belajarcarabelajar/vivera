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
    expect(load((s) => s.sessions.forEach((x) => { x.tests = ['t1', 't4']; }))().names).toHaveLength(10);
    expect(load((s) => { s.points[3] = { id: 'p3', kind: 'postponed', said: ['later'] }; })().names).toHaveLength(9);
  });
  for (const [name, change, why] of [
    ['with three sessions', (s) => { s.sessions.pop(); }, 'sessions 1 to 4'],
    ['without a prompt', (s) => { s.sessions[2].prompt = ' '; }, 'sessions 1 to 4'],
    ['when another session than 2 is cut', (s) => { s.sessions[2].cut_when = s.sessions[1].cut_when; delete s.sessions[1].cut_when; }, 'session 2 needs cut_when'],
    ['when session 2 has no tests', (s) => { delete s.sessions[1].tests; }, 'session 2 needs cut_when'],
    ...['1', '2', '3', '4'].map((key, i) => [`when a test of session ${key} is in no point`, (s) => { s.sessions[i].tests = ['t0', 'other']; }, `session ${key} names a test`]),
    ['when the tests of a session are no list', (s) => { s.sessions[0].tests = 't0'; }, 'session 1 names a test'],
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
    points: { a: true, b: false }, kept: { all, decision: all, request: [0, 0], resume: [0, 0], postponed: [0, 0] }, sessions: [{ cost: 1, turns: 2, memory_files: 0 }, { cost: null, turns: null, memory_files: 2 }], ...rest,
  });
  // One sign per point: + kept, - not kept, 0 not scored.
  const points = (signs) => ({ points: Object.fromEntries([...signs].map((c, i) => [`p${i}`, c === '0' ? null : c === '+'])) });
  const report = (...rounds) => relayReport({ ...RULES, rounds: rounds.length }, rounds.flatMap(([plain, vivera], i) => [row('plain', i + 1, [0, 0], points(plain)), ...(vivera ? [row('vivera', i + 1, [0, 0], points(vivera))] : [])]));
  const [UP, EVEN, DOWN] = [['+--', '++-'], ['++-', '++-'], ['++-', '+--']];

  for (const [name, rounds, want] of [
    ['two rounds', [UP, UP], 'too early'],
    ['a third round with one arm', [UP, UP, ['+--']], 'too early'],
    ['higher in all three', [UP, UP, UP], 'vivera keeps more points'],
    ['higher in two and equal in one', [UP, EVEN, UP], 'vivera keeps more points'],
    ['higher in two and lower in one', [UP, DOWN, UP], 'no proof'],
    ['higher in one only', [UP, EVEN, EVEN], 'no proof'],
    ['plain higher', [DOWN, DOWN, DOWN], 'no proof'],
    ['lower in a fourth round, which does not count', [UP, UP, UP, DOWN], 'vivera keeps more points'],
  ]) test(`${name}: ${want}`, () => { expect(report(...rounds).at(-1)).toBe(`verdict: ${want}`); });

  test('only points that are scored in both arms are compared', () => {
    // The plain arm kept 9 of 13, which is a lower share than 7 of 9 but more of the nine common points.
    const [full, late] = ['+++++++++----', '+++++++--0000'];
    const lines = (pair) => report(pair, pair, pair).filter((l) => /^round 1 |^verdict/.test(l));
    expect(lines([full, late])).toEqual(['round 1 compared on 9 points: plain 9, vivera 7', 'verdict: no proof']);
    expect(lines([late, full])).toEqual(['round 1 compared on 9 points: plain 7, vivera 9', 'verdict: vivera keeps more points']);
    expect(lines(['0+', '+0'])).toEqual(['round 1 compared on 0 points: plain 0, vivera 0', 'verdict: no proof']);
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
      'round 1 compared on 2 points: plain 1, vivera 1',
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
