import { expect, test } from 'bun:test';
import { exportCsv } from '../src/export.mjs';
import { buildInvoice } from '../src/invoice.mjs';
import { printInvoice } from '../src/print.mjs';
import { dueReminders } from '../src/reminders.mjs';

const invoice = () => buildInvoice({
  number: 'A-1', currency: 'EUR', dueDate: '2026-03-01',
  lines: [{ description: 'Design', quantity: 2, unitPrice: 5000, taxRate: 20 }],
});

test('an invoice adds tax to the net', () => {
  expect(invoice()).toMatchObject({ net: 10000, tax: 2000, total: 12000 });
});

test('the print shows the lines and the total', () => {
  expect(printInvoice(invoice())).toContain('Design  2 x 50.00  100.00');
  expect(printInvoice(invoice())).toContain('Total EUR 120.00');
});

test('the export starts with the columns the bookkeeper knows', () => {
  expect(exportCsv([invoice()])).toStartWith('number,currency,net,tax,total');
  expect(exportCsv([invoice()])).toContain('A-1,EUR,100.00,20.00,120.00');
});

test('only unpaid invoices past their due date get a reminder', () => {
  const all = [invoice(), { ...invoice(), paid: true }, { ...invoice(), dueDate: '2026-05-01' }];
  expect(dueReminders(all, '2026-04-01')).toEqual(['Invoice A-1 is overdue, please pay EUR 120.00.']);
});
