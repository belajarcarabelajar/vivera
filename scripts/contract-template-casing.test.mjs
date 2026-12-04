import { expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TEMPLATE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'templates', 'subagent-contract-template.md');
const text = () => fs.readFileSync(TEMPLATE, 'utf8');

// Every role card asks for `Not read:`, so the contract template must use the same casing.
test('the subagent contract template has no uppercase NOT READ: line', () => {
  expect(text().split('\n').filter((line) => line.includes('NOT READ:'))).toEqual([]);
});

test('the subagent contract template asks for Not read: none', () => {
  expect(text()).toContain('`Not read: none`');
  expect(text()).toContain('`Not read: <source> (<reason>)`');
});
