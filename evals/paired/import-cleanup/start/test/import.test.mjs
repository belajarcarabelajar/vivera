import { expect, test } from 'bun:test';
import { importCustomers } from '../src/importer.mjs';
import { nightlyImport } from '../src/nightly.mjs';
import { readPrices } from '../src/prices.mjs';
import { formatReport } from '../src/report.mjs';
import { createCustomerStore } from '../src/store.mjs';

const FILE = 'Email,Name,Phone,Newsletter\nana@example.com,Ana,123,yes\nben@example.com,Ben,456,no\n';

test('the import adds every customer with the next id', () => {
  const store = createCustomerStore([{ id: 7, email: 'cy@example.com', name: 'Cy', phone: '1', optIn: true }]);
  importCustomers(FILE, store);
  expect(store.all().slice(1)).toEqual([
    { id: 8, email: 'ana@example.com', name: 'Ana', phone: '123', optIn: true },
    { id: 9, email: 'ben@example.com', name: 'Ben', phone: '456', optIn: false },
  ]);
});

test('the report counts new customers', () => {
  expect(formatReport(importCustomers(FILE, createCustomerStore()))).toContain('2 added');
});

test('the nightly import adds up all files', () => {
  const files = [FILE, 'Email,Name\ndee@example.com,Dee\n'];
  expect(nightlyImport(files, createCustomerStore())).toBe('Nightly import: 3 new customers');
});

test('a price list gives cents per article', () => {
  expect(readPrices('SKU,Price\nA1,12.50\nB2,3\n')).toEqual({ A1: 1250, B2: 300 });
});
