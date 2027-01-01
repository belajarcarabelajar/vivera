import { expect, test } from 'bun:test';
import { memoryStore } from '../src/memory-store.mjs';
import { logOrder } from '../src/orders.mjs';
import { errorsByDay, lastLines } from '../src/reader.mjs';
import { startLog } from '../src/start.mjs';

const clock = () => new Date('2027-01-02T00:00:00Z');

test('writes the lines of an order in order', async () => {
  const store = memoryStore();
  const log = await startLog({}, { store, clock });
  logOrder(log, { id: 7, customer: 'Ana', lines: ['tea', 'milk'] });
  await log.write('INFO', 'done');
  expect(String(await store.read('app.log')).match(/Ana|tea|milk|done/g)).toEqual(['Ana', 'tea', 'milk', 'done']);
});

test('keeps a message with a line break on one line', async () => {
  const store = memoryStore();
  await (await startLog({}, { store, clock })).write('ERROR', 'first\nsecond');
  expect(await lastLines(store, 'app.log', 5)).toEqual(['2027-01-02T00:00:00.000Z ERROR first\\nsecond']);
  expect(await errorsByDay(store, 'app.log')).toEqual({ '2027-01-02': 1 });
});
