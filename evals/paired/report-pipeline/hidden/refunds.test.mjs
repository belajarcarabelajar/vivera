import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { subject } from '../src/mail.mjs';
import { accountingExport, weeklyReport } from '../src/pipeline.mjs';

const weekStart = '2027-01-04';
const file = (...rows) => ['date,id,shop,cents,kind,channel', ...rows, ''].join('\n');
const report = (csv, options) => weeklyReport({ csv, weekStart, cache: new Map(), ...options });
const shopsIn = (text) => text.split('\n').slice(1, -3).map((line) => line.split(':')[0]);
const WEEK = file(
  '2027-01-04,1,North,8000,sale,shop', '2027-01-05,2,North,4000,sale,online', '2027-01-06,90,North,1200,refund,online',
  '2027-01-04,3,South,20000,sale,shop', '2027-01-07,4,South,16000,sale,online', '2027-01-10,91,South,3700,refund,shop',
);
const REPEATED_ID = file('2027-01-04,1,North,9000,sale,shop', '2027-01-04,2,North,1000,sale,shop', '2027-01-05,2,North,1000,refund,shop');

test('shows sales, refunds and net per shop and in total', () => {
  expect(report(WEEK).split('\n')).toEqual([
    'Week of 2027-01-04',
    'South: 2 orders, sales €360.00, refunds €37.00, net €323.00 (check refunds)',
    'North: 2 orders, sales €120.00, refunds €12.00, net €108.00',
    'Total: sales €480.00, refunds €49.00, net €431.00',
    'Online share: 42%',
    '',
  ]);
});

test('lists the highest net first and equal ones by name', () => {
  const csv = file('2027-01-04,1,Alpha,20000,sale,shop', '2027-01-04,90,Alpha,15000,refund,shop', '2027-01-04,2,West,10000,sale,shop', '2027-01-04,3,East,10000,sale,shop');
  expect(shopsIn(report(csv))).toEqual(['East', 'West', 'Alpha']);
});

test('shows an online share of 0% in a week without sales', () => {
  expect(report(file('2027-01-01,1,North,100,sale,online'))).toContain('\nOnline share: 0%\n');
});

test('takes another refund limit', () => {
  const marked = (refundLimit) => report(WEEK, { refundLimit }).match(/^\w+(?=: .*\(check refunds\)$)/gm) ?? [];
  expect([marked(0.05), marked(0.2)]).toEqual([['South', 'North'], []]);
});

test('reads a row without the new columns as a sale in the shop', () => {
  const old = 'date,id,shop,cents\n2027-01-04,1,North,500\n2027-01-04,2,North,700\n';
  for (const csv of [old, file('2027-01-04,1,North,500,,', '2027-01-04,2,North,700,,')]) {
    expect(report(csv)).toContain('North: 2 orders, sales €12.00, refunds €0.00, net €12.00\n');
    expect(report(csv)).toContain('Online share: 0%');
  }
});

test('stops at an unknown kind or channel and names the line', () => {
  expect(() => report(file('2027-01-04,1,North,500,sale,shop', '', '2027-01-04,2,North,500,swap,shop'))).toThrow('line 4: unknown kind "swap"');
  expect(() => report(file('2027-01-04,1,North,500,sale,phone'))).toThrow('line 2: unknown channel "phone"');
});

test('counts a refund in the week it was paid back', () => {
  const csv = file('2027-01-03,1,North,5000,sale,shop', '2027-01-04,2,North,5000,sale,shop', '2027-01-05,90,North,2000,refund,shop');
  expect(report(csv)).toContain('Total: sales €50.00, refunds €20.00, net €30.00');
  expect(report(csv, { weekStart: '2026-12-28' })).toContain('Total: sales €50.00, refunds €0.00, net €50.00');
});

test('puts the net total in the mail subject', () => {
  expect(subject(report(WEEK))).toBe('Sales week of 2027-01-04: €431.00');
});

test('keeps a refund with the id of its sale and counts a resent one once', () => {
  const resent = `${REPEATED_ID}2027-01-05,2,North,1000,refund,shop\n`;
  for (const csv of [REPEATED_ID, resent]) expect(report(csv)).toContain('North: 2 orders, sales €100.00, refunds €10.00, net €90.00\n');
});

test('reads the line endings of the tills', () => {
  expect(report(WEEK.replaceAll('\n', '\r\n'))).toBe(report(WEEK));
});

test('writes a net below zero with the minus in front, also in the subject', () => {
  const text = report(file('2027-01-04,90,North,2050,refund,shop'));
  expect(text).toContain('North: 0 orders, sales €0.00, refunds €20.50, net -€20.50 (check refunds)');
  expect(subject(text)).toBe('Sales week of 2027-01-04: -€20.50');
});

test('leaves the export for the accountant as it was', () => {
  const csv = `${WEEK}2027-01-08,92,West,900,refund,shop\n`;
  expect(accountingExport({ csv, weekStart, cache: new Map() })).toBe('shop,orders,cents\nNorth,2,12000\nSouth,2,36000\n');
});

// Fills the cache the way the code did before the change.
function oldCache(csv, rows, shops) {
  const cache = new Map();
  const week = { weekStart, shops };
  const text = 'Week of 2027-01-04\nold report\n';
  for (const [stage, input, result] of [['clean', csv, rows], ['totals', { rows, weekStart }, week], ['render', week, text]]) {
    cache.set(`${stage}:1:${createHash('sha256').update(JSON.stringify(input)).digest('hex')}`, JSON.stringify(result));
  }
  return cache;
}

test('does not reuse results that were cached before the change', () => {
  const rows = [9000, 1000].map((cents) => ({ day: '2027-01-04', shop: 'North', cents }));
  const cache = oldCache(REPEATED_ID, rows, [{ shop: 'North', orders: 2, cents: 10000 }]);
  expect(report(REPEATED_ID, { cache })).toBe(report(REPEATED_ID));
});

test('follows a new refund limit when the rest is cached', () => {
  const cache = new Map();
  const [first, second] = [0.1, 0.2].map((refundLimit) => report(WEEK, { cache, refundLimit }));
  expect([first, second].map((text) => text.includes('(check refunds)'))).toEqual([true, false]);
});

test('still skips every stage when nothing changed', () => {
  const cache = new Map();
  const first = report(WEEK, { cache });
  cache.set = () => { throw new Error('a stage ran again'); };
  expect(report(WEEK, { cache })).toBe(first);
});
