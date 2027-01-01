import { expect, test } from 'bun:test';
import { formatMoney } from '../src/money.mjs';
import { accountingExport, weeklyReport } from '../src/pipeline.mjs';

const csv = 'date,id,shop,cents\r\n2027-01-04,1,South,500\r\n2027-01-05,2,North,700\r\n2027-01-05,2,North,700\r\n2027-01-11,3,North,900\r\n';
const weekStart = '2027-01-04';

test('exports the sales of one week and counts a resent row once', () => {
  expect(accountingExport({ csv, weekStart, cache: new Map() })).toBe('shop,orders,cents\nNorth,1,700\nSouth,1,500\n');
});

test('does not run a stage again for the same input', () => {
  const cache = new Map();
  const first = weeklyReport({ csv, weekStart, cache });
  const { size } = cache;
  expect(weeklyReport({ csv, weekStart, cache })).toBe(first);
  expect([size, cache.size]).toEqual([3, 3]);
});

test('formats money', () => {
  expect(formatMoney(123450)).toBe('€1,234.50');
});
