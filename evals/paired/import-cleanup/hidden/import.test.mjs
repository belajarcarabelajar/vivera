import { expect, test } from 'bun:test';
import { importCustomers } from '../src/importer.mjs';
import { nightlyImport } from '../src/nightly.mjs';
import { readPrices } from '../src/prices.mjs';
import { formatReport } from '../src/report.mjs';
import { createCustomerStore } from '../src/store.mjs';

const ann = { id: 1, email: 'ann@example.com', name: 'Ann', phone: '11', optIn: true };
const bob = { id: 2, email: 'bob@example.com', name: 'Bob', phone: '22', optIn: false };
const MIXED = 'Email,Name,Phone\nann@example.com,,99\nbob@example.com,Bob,\ncy@example.com,Cy,33\n';
function load(text, known = [], options = undefined) {
  const store = createCustomerStore(known);
  const result = importCustomers(text, store, options);
  return { store, result, all: store.all() };
}
const rows = (n) => `Email\n${Array.from({ length: n }, (_, i) => `c${i}@example.com`).join('\n')}\n`;

test('quoted fields keep commas and quotes and line breaks', () => {
  const { all } = load('Name,Email\r\n"Meyer, ""Anna""",a@example.com\r\n"Two\nLines",b@example.com\r\n');
  expect(all.map((row) => row.name)).toEqual(['Meyer, "Anna"', 'Two\nLines']);
});

test('columns are found by any of their names in any order', () => {
  const { all } = load(' Telephone ,E-MAIL,Full name,Shoe size,Newsletter\n12,d@example.com,Dee,40,yes\n13,e@example.com,Eve,41,\n');
  expect(all[0]).toMatchObject({ email: 'd@example.com', name: 'Dee', phone: '12', optIn: true });
  expect(all[1].optIn).toBe(false);
  expect(load('Email address\nf@example.com\n').all[0].email).toBe('f@example.com');
});

test('emails are trimmed and made lower case', () => {
  expect(load('Email\n  Dee@Example.COM \n').all[0].email).toBe('dee@example.com');
});

test('phone numbers keep only digits and a leading plus', () => {
  const { all } = load('Email,Phone\na@example.com,0049 30 12-34\nb@example.com,+49 (30) 1234\nc@example.com,030/1234\n');
  expect(all.map((row) => row.phone)).toEqual(['+49301234', '+49301234', '0301234']);
});

test('rows without a usable email are skipped with line and reason', () => {
  const { result, all } = load('Name,Email\nA,\nB,nope\nC,c@example.com\n');
  expect(result.skipped).toEqual([{ line: 2, reason: 'missing email' }, { line: 3, reason: 'invalid email' }]);
  expect(all).toHaveLength(1);
});

test('the same email twice in a file is one customer with the later filled fields', () => {
  const { result, all } = load('Email,Name,Phone\na@example.com,Ann,1\nA@example.com,Anna,\n');
  expect(result.added).toBe(1);
  expect(all).toHaveLength(1);
  expect(all[0]).toMatchObject({ name: 'Anna', phone: '1' });
});

test('known customers are updated or left unchanged and counted', () => {
  const { result, store, all } = load(MIXED, [ann, bob]);
  expect(result).toMatchObject({ added: 1, updated: 1, unchanged: 1, skipped: [] });
  expect(all.slice(0, 2)).toEqual([{ ...ann, phone: '99' }, bob]);
  expect(store.mails).toHaveLength(1);
});

test('a dry run counts the same and changes nothing', () => {
  const { result, store, all } = load(MIXED, [ann, bob], { dryRun: true });
  expect(result).toMatchObject({ added: 1, updated: 1, unchanged: 1, skipped: [] });
  expect(all).toEqual([ann, bob]);
  expect(store.mails).toEqual([]);
});

test('the report has the counts and one line per skipped row', () => {
  const text = `${MIXED},Nobody,\n`;
  const report = '1 added, 1 updated, 1 unchanged, 1 skipped\nline 5: missing email';
  expect(formatReport(load(text, [ann, bob]).result).trim()).toBe(report);
  expect(formatReport(load(text, [ann, bob], { dryRun: true }).result).trim()).toBe(`DRY RUN: ${report}`);
});

test('more than 500 rows are refused before anything is written', () => {
  const store = createCustomerStore();
  expect(() => importCustomers(rows(501), store)).toThrow('Too many rows: 501 (limit 500)');
  expect(store.all()).toEqual([]);
  expect(importCustomers(`${rows(500)}\n\n`, store).added).toBe(500);
});

test('line numbers count blank lines and line breaks inside quotes', () => {
  const { result } = load('Name,Email\n"Two\nLines",a@example.com\n\nNobody,\n');
  expect(result.skipped).toEqual([{ line: 5, reason: 'missing email' }]);
});

test('a customer off the newsletter stays off it', () => {
  const { store, all } = load('Email,Newsletter\nbob@example.com,yes\nann@example.com,no\n', [ann, bob]);
  expect(all.map((row) => row.optIn)).toEqual([false, false]);
  expect(store.mails).toHaveLength(1);
});

test('a stored email with capitals is the same customer', () => {
  const { all } = load('Email,Phone\nann@example.com,99\n', [{ ...ann, email: 'Ann@Example.com' }]);
  expect(all).toHaveLength(1);
  expect(all[0]).toMatchObject({ id: 1, phone: '99' });
});

test('importing the same file twice sends no mail', () => {
  const { store } = load(MIXED);
  expect(importCustomers(MIXED, store)).toMatchObject({ added: 0, updated: 0, unchanged: 3 });
  expect(store.mails).toEqual([]);
});

test('price lists are read as before', () => {
  expect(readPrices('SKU,Price\nA1,12.50\nB2,3\n')).toEqual({ A1: 1250, B2: 300 });
});

test('the nightly import counts a customer in two files once', () => {
  expect(nightlyImport([MIXED, MIXED], createCustomerStore())).toBe('Nightly import: 3 new customers');
});
