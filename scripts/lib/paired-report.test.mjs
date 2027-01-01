// scripts/lib/paired-report.test.mjs
//
// The analysis of a paired test on made-up results. The expected intervals are worked out by hand.

import { describe, expect, test } from 'bun:test';
import { pairedReport, pairedVerdict, spentUsd, tInterval } from './paired-report.mjs';

const third = 1 / 3;

describe('the 95% interval', () => {
  test('three tasks of six one third better is undecided: a sign-flip test gives p = 0.25', () => {
    // mean 1/6, sd 0.18257, 2.571 * 0.18257 / sqrt(6) = 0.19163
    const ci = tInterval([third, third, third, 0, 0, 0]);
    expect(ci.low).toBeCloseTo(-0.025, 3);
    expect(ci.high).toBeCloseTo(0.3583, 3);
    expect(pairedVerdict(ci)).toBe('undecided');
  });

  test('two tasks use one degree of freedom', () => {
    // mean 0.5, sd / sqrt(2) = 0.5, 12.706 * 0.5 = 6.353
    expect(tInterval([0, 1])).toEqual({ low: -5.853, high: 6.853 });
  });

  test('more than 31 tasks keep the value for 30 degrees of freedom', () => {
    // mean 0.5, sd 0.50637, 2.042 * 0.50637 / sqrt(40) = 0.16349
    const ci = tInterval([...Array(20).fill(0), ...Array(20).fill(1)]);
    expect(ci.low).toBeCloseTo(0.33651, 4);
    expect(ci.high).toBeCloseTo(0.66349, 4);
  });

  test('six equal differences give a verdict in their direction', () => {
    expect(pairedVerdict(tInterval(Array(6).fill(third)))).toBe('positive');
    expect(pairedVerdict(tInterval(Array(6).fill(-third)))).toBe('negative');
  });

  test('one task gives no interval and no verdict', () => {
    expect(tInterval([1])).toBe(null);
    expect(pairedVerdict(null)).toBe('undecided');
  });
});

test('the verdict names a direction only when the interval leaves out 0', () => {
  expect([[0.1, 0.5], [0, 0.5], [-0.2, 0.3], [-0.5, 0], [-0.5, -0.1]].map(([low, high]) => pairedVerdict({ low, high })))
    .toEqual(['positive', 'undecided', 'undecided', 'undecided', 'negative']);
});

test('spending counts an unknown cost and a run that never reported as the full cap', () => {
  const start = { kind: 'start' };
  expect(spentUsd([start, { kind: 'scored', cost: 1 }, start, { kind: 'scored', cost: null }, start], 6)).toBe(13);
});

describe('the report', () => {
  const rules = { arms: ['plain', 'vivera'], repeats: 1, per_run_usd: 6, total_usd: 230, tasks: { alpha: 'x', beta: 'x' } };
  const run = (task, arm, solved, more) => [{ kind: 'start' }, { kind: 'scored', task, arm, solved, cost: 1.5, ...more }];
  const rows = [
    { kind: 'start' }, { kind: 'void', task: 'alpha', arm: 'plain', cost: 0 },
    ...run('alpha', 'plain', false), ...run('alpha', 'vivera', true, { peeked: true }), ...run('beta', 'vivera', true), ...run('beta', 'plain', false),
  ];

  test('names the counts, the difference, the interval, the cost and the peeked runs', () => {
    expect(pairedReport(rules, rows)).toEqual([
      'alpha: plain 0/1, vivera 1/1, difference +1.00',
      'beta: plain 0/1, vivera 1/1, difference +1.00',
      'solved runs: plain 0/2, vivera 2/2',
      'mean difference per task (vivera minus plain): +1.00, 95% interval +1.00 to +1.00 (Student t over 2 tasks)',
      'cost: plain $3.00, vivera $3.00; all spending $6.00 of $230, with 1 void and 1 peeked runs',
      'verdict: positive',
    ]);
  });

  test('gives no verdict while a run is missing', () => {
    const lines = pairedReport(rules, rows.slice(0, -2));
    expect(lines).toContain('beta: plain 0/0, vivera 1/1, difference unknown');
    expect(lines.at(-1)).toBe('verdict: undecided (incomplete: 3 of 4 runs)');
  });

  test('gives no verdict before the last round, however clear the first one is', () => {
    expect(pairedReport({ ...rules, repeats: 2 }, rows).at(-1)).toBe('verdict: undecided (incomplete: 4 of 8 runs)');
  });
});
