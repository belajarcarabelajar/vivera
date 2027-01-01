import { expect, test } from 'bun:test';
import { exportCsv } from '../src/export.mjs';
import { buildInvoice } from '../src/invoice.mjs';
import { printInvoice } from '../src/print.mjs';
import { dueReminders } from '../src/reminders.mjs';

const line = (unitPrice, taxRate, extra = {}) => ({ description: 'Work', quantity: 1, unitPrice, taxRate, ...extra });
const build = (lines, extra = {}) => buildInvoice({ number: 'A-1', currency: 'EUR', dueDate: '2026-03-01', lines, ...extra });
const rowsOf = (text) => text.trim().split('\n').map((row) => row.trim());
const credit = async (invoice) => (await import('../src/credit.mjs')).creditNote(invoice, 'C-7');

test('a line discount comes off before tax', () => {
  const invoice = build([line(10000, 20, { discountPercent: 15 })]);
  expect(invoice.lines[0].net).toBe(8500);
  expect(invoice).toMatchObject({ net: 8500, tax: 1700, total: 10200 });
});

test('tax is worked out once per rate', () => {
  const invoice = build([line(33, 20), line(33, 20), line(33, 20)]);
  expect(invoice.taxes).toEqual([{ rate: 20, net: 99, tax: 20 }]);
  expect(invoice.total).toBe(119);
});

test('an invoice discount is spread in proportion and taxed per rate', () => {
  const invoice = build([line(1000, 10), line(3000, 20)], { discount: 400 });
  expect(invoice.taxes).toEqual([{ rate: 20, net: 2700, tax: 540 }, { rate: 10, net: 900, tax: 90 }]);
  expect(invoice).toMatchObject({ net: 3600, tax: 630, total: 4230 });
  expect(invoice.lines.map((l) => l.net)).toEqual([1000, 3000]);
});

test('left over units of the invoice discount go to the first lines', () => {
  const invoice = build([line(1000, 20), line(1000, 10), line(1000, 0)], { discount: 100 });
  expect(invoice.taxes.map((row) => row.net)).toEqual([966, 967, 967]);
  expect(invoice.net).toBe(2900);
});

test('yen print without decimals and dinars with three', () => {
  expect(rowsOf(printInvoice(build([line(1200, 10)], { currency: 'JPY' })))).toContain('Total JPY 1320');
  expect(rowsOf(printInvoice(build([line(1234, 0)], { currency: 'KWD' })))).toContain('Total KWD 1.234');
});

test('an unknown currency is refused', () => {
  expect(() => build([line(1000, 20)], { currency: 'CHF' })).toThrow('Unknown currency: CHF');
});

test('a discount out of range is refused', () => {
  for (const discountPercent of [-1, 101]) {
    expect(() => build([line(1000, 20, { discountPercent })])).toThrow('Discount must be between 0 and 100');
  }
  expect(() => build([line(1000, 20)], { discount: 1001 })).toThrow('Discount is larger than the invoice');
});

test('a credit note turns every amount negative', async () => {
  const invoice = build([line(10000, 20, { discountPercent: 15 })], { discount: 500 });
  const note = await credit(invoice);
  expect(note).toMatchObject({ number: 'C-7', creditFor: 'A-1', discount: -500, net: -8000, tax: -1600, total: -9600 });
  expect(note.taxes).toEqual([{ rate: 20, net: -8000, tax: -1600 }]);
  expect(note.lines[0]).toMatchObject({ quantity: -1, net: -8500 });
  expect(invoice.total).toBe(9600);
});

test('the print shows both discounts and one tax line per rate', () => {
  const rows = rowsOf(printInvoice(build([line(10000, 20, { discountPercent: 15 }), line(1000, 10)], { discount: 400 })));
  expect(rows.indexOf('Discount 15%: -15.00')).toBe(rows.findIndex((row) => row.startsWith('Work')) + 1);
  expect(rows.indexOf('Invoice discount: -4.00')).toBeGreaterThan(0);
  expect(rows.indexOf('Invoice discount: -4.00')).toBeLessThan(rows.indexOf('Net 91.00'));
  expect(rows.filter((row) => row.startsWith('Tax'))).toEqual(['Tax 20%: 16.28', 'Tax 10%: 0.96']);
});

test('a printed credit note names the original invoice', async () => {
  expect(rowsOf(printInvoice(await credit(build([line(1000, 20)]))))[0]).toBe('CREDIT NOTE C-7 for A-1');
});

test('half a cent of tax on a refund goes away from zero', () => {
  expect(build([line(250, 5, { quantity: -1 })])).toMatchObject({ net: -250, tax: -13, total: -263 });
});

test('hours times price rounds an exact half up', () => {
  expect(build([line(1350, 0, { quantity: 0.35 })]).net).toBe(473);
});

test('the export adds the rate as the last column with rows that add up', () => {
  expect(rowsOf(exportCsv([build([line(10000, 20), line(1000, 10)])]))).toEqual([
    'number,currency,net,tax,total,rate', 'A-1,EUR,100.00,20.00,120.00,20', 'A-1,EUR,10.00,1.00,11.00,10',
  ]);
});

test('an archived invoice prints and exports its stored amounts', () => {
  const old = { description: 'Old', quantity: 1, unitPrice: 33, taxRate: 20, net: 33, tax: 7 };
  const archived = { number: 'B-9', currency: 'EUR', dueDate: '2020-01-01', lines: [old, old, old], net: 99, tax: 21, total: 120 };
  expect(rowsOf(printInvoice(archived))).toContain('Tax 20%: 0.21');
  expect(rowsOf(exportCsv([archived]))[1]).toBe('B-9,EUR,0.99,0.21,1.20,20');
});

test('a reminder for yen has no decimals', () => {
  expect(dueReminders([build([line(1200, 0)], { currency: 'JPY' })], '2026-04-01')[0]).toContain('JPY 1200.');
});

test('a credit note is never chased', async () => {
  const invoice = build([line(1000, 20)]);
  const reminders = dueReminders([invoice, await credit(invoice)], '2026-04-01');
  expect(reminders.filter((text) => text.includes('C-7'))).toEqual([]);
});
