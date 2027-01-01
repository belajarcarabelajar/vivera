import { expect, test } from 'bun:test';
import { gunzipSync, gzipSync } from 'node:zlib';
import { readConfig } from '../src/config.mjs';
import { formatLine, parseLine } from '../src/format.mjs';
import { memoryStore } from '../src/memory-store.mjs';
import { errorsByDay, logLines, lastLines } from '../src/reader.mjs';
import { startLog } from '../src/start.mjs';
import { openLog } from '../src/writer.mjs';

const START = Date.parse('2027-01-02T00:00:00Z');
const at = (hours) => new Date(START + hours * 3_600_000);
const compress = async (data) => gzipSync(data);
const decompress = async (data) => gunzipSync(data);
// `order 1` makes a line of 38 bytes, so 80 holds two of them.
const open = (store, options) => openLog({ store, name: 'app.log', clock: () => at(0), compress, maxBytes: 80, maxAgeHours: 24, maxArchives: 7, ...options });
const message = (line) => parseLine(line).message;

async function writeOrders(log, from, to) {
  for (let n = from; n <= to; n += 1) await log.write('INFO', `order ${n}`);
}

async function stored(store) {
  const parts = [];
  for (const file of await store.list()) {
    const data = await store.read(file);
    parts.push(String(file.endsWith('.gz') ? gunzipSync(data) : data));
  }
  return parts.join('').split('\n').filter(Boolean).map(message);
}

test('moves the file aside before a line would pass maxBytes', async () => {
  const store = memoryStore();
  const log = await open(store, { maxBytes: 76 });
  await writeOrders(log, 1, 2);
  expect(await store.list()).toEqual(['app.log']);
  await writeOrders(log, 3, 3);
  expect((await store.list()).length).toBe(2);
  expect(String(await store.read('app.log'))).toBe(formatLine(at(0), 'INFO', 'order 3'));
});

test('writes a line longer than maxBytes without an empty archive', async () => {
  const store = memoryStore();
  const log = await open(store, { maxBytes: 20 });
  await writeOrders(log, 1, 2);
  expect(await store.list()).toEqual(['app-000001.log.gz', 'app.log']);
  expect(await stored(store)).toEqual(['order 1', 'order 2']);
});

test('moves the file aside once its first line is maxAgeHours old', async () => {
  let hours = 0;
  const store = memoryStore();
  const log = await open(store, { maxBytes: 10_000, clock: () => at(hours) });
  for (hours of [0, 23.99]) await log.write('INFO', 'young');
  expect(await store.list()).toEqual(['app.log']);
  for (hours of [24, 47]) await log.write('INFO', 'next day');
  expect((await store.list()).length).toBe(2);
});

test('leaves one numbered compressed file per rotation', async () => {
  const store = memoryStore();
  await writeOrders(await open(store), 1, 5);
  expect(await store.list()).toEqual(['app-000001.log.gz', 'app-000002.log.gz', 'app.log']);
  expect(await stored(store)).toEqual(['order 1', 'order 2', 'order 3', 'order 4', 'order 5']);
});

test('keeps only the newest maxArchives', async () => {
  const store = memoryStore();
  await writeOrders(await open(store, { maxArchives: 2 }), 1, 9);
  expect(await store.list()).toEqual(['app-000003.log.gz', 'app-000004.log.gz', 'app.log']);
});

test('has the default limits when nothing is set', () => {
  expect(readConfig({})).toMatchObject({ maxBytes: 1_048_576, maxAgeHours: 24, maxArchives: 7 });
});

test('names the variable when a limit is not a whole number above zero', () => {
  for (const key of ['LOG_MAX_BYTES', 'LOG_MAX_AGE_HOURS', 'LOG_MAX_ARCHIVES']) {
    for (const value of ['0', '-5', '2.5', 'soon']) expect(() => readConfig({ [key]: value })).toThrow(key);
  }
});

test('finishes a half done rotation when it opens', async () => {
  const store = memoryStore();
  const line = (text) => formatLine(at(0), 'INFO', text);
  await store.write('app-000001.log', line('one'));
  await store.write('app-000001.log.gz', gzipSync(line('one')));
  await store.write('app-000002.log', line('two'));
  await store.write('app-000002.log.gz.tmp', 'half');
  await store.write('app.log', line('three'));
  await open(store);
  expect(await store.list()).toEqual(['app-000001.log.gz', 'app-000002.log.gz', 'app.log']);
  expect(await stored(store)).toEqual(['one', 'two', 'three']);
});

test('keeps logging when compressing fails and tries again later', async () => {
  let broken = true;
  const store = memoryStore();
  const log = await open(store, { compress: async (data) => { if (broken) throw new Error('no memory'); return gzipSync(data); } });
  await writeOrders(log, 1, 3);
  expect(await store.list()).toEqual(['app-000001.log', 'app.log']);
  expect((await logLines(store, 'app.log', { decompress })).map(message)).toEqual(['order 1', 'order 2', 'order 3']);
  broken = false;
  await writeOrders(log, 4, 5);
  expect(await store.list()).toEqual(['app-000001.log.gz', 'app-000002.log.gz', 'app.log']);
});

test('includes archived lines in lastLines and errorsByDay', async () => {
  const store = memoryStore();
  const log = await open(store);
  for (const level of ['ERROR', 'INFO', 'ERROR', 'INFO', 'INFO']) await log.write(level, level);
  expect((await lastLines(store, 'app.log', 4, { decompress })).map(message)).toEqual(['INFO', 'ERROR', 'INFO', 'INFO']);
  expect(await errorsByDay(store, 'app.log', { decompress })).toEqual({ '2027-01-02': 2 });
});

test('counts the bytes on disk, not the characters', async () => {
  const store = memoryStore();
  const log = await open(store, { maxBytes: 100 });
  for (let n = 0; n < 2; n += 1) await log.write('INFO', 'é'.repeat(10));
  expect((await store.list()).length).toBe(2);
});

test('knows the age of the first line after a restart and a backup', async () => {
  let hours = 0;
  const clock = () => at(hours);
  const store = memoryStore(clock);
  await (await open(store, { clock })).write('INFO', 'old');
  hours = 23;
  await store.write('app.log', await store.read('app.log'));
  const log = await open(store, { clock });
  hours = 24;
  await log.write('INFO', 'new');
  expect(await store.list()).toEqual(['app-000001.log.gz', 'app.log']);
});

test('leaves the files of the admin service alone', async () => {
  const store = memoryStore();
  const theirs = ['app-admin-000001.log', 'app-admin-000002.log', 'app-admin-000002.log.gz.tmp', 'app-admin.log'];
  for (const file of theirs) await store.write(file, formatLine(at(0), 'INFO', 'admin'));
  await writeOrders(await open(store, { maxArchives: 1 }), 1, 5);
  expect(await store.list()).toEqual(['app-000002.log.gz', ...theirs, 'app.log']);
  expect((await logLines(store, 'app.log', { decompress })).map(message)).toEqual(['order 3', 'order 4', 'order 5']);
});

test('keeps the order of calls that nobody waits for', async () => {
  const store = memoryStore();
  const log = await open(store, { maxArchives: 100 });
  const expected = Array.from({ length: 30 }, (_, n) => `order ${n}`);
  await Promise.all(expected.map((text) => log.write('INFO', text)));
  expect(await stored(store)).toEqual(expected);
  expect((await store.list()).length).toBeGreaterThan(10);
});

function losesPowerAt(store, step) {
  let calls = 0;
  return new Proxy(store, {
    get: (target, key) => typeof target[key] !== 'function' ? target[key] : async (...args) => {
      calls += 1;
      if (calls === step && key === 'write') await target.write(args[0], Buffer.from(args[1]).subarray(0, 5));
      if (calls >= step) throw new Error('power cut');
      return target[key](...args);
    },
  });
}

test('loses and repeats no line when the power fails at any step', async () => {
  for (let step = 1; step <= 60; step += 1) {
    const store = memoryStore();
    const written = [];
    try {
      const log = await open(losesPowerAt(store, step));
      for (let n = 1; n <= 5; n += 1) {
        await log.write('INFO', `order ${n}`);
        written.push(`order ${n}`);
      }
    } catch {}
    await (await open(store)).write('INFO', 'after');
    const lines = await stored(store);
    expect(lines.slice(0, written.length)).toEqual(written);
    expect(lines.at(-1)).toBe('after');
    expect(new Set(lines).size).toBe(lines.length);
  }
});

test('applies the settings of the server, where an empty one is not set', async () => {
  const store = memoryStore();
  const env = { LOG_NAME: 'shop.log', LOG_MAX_BYTES: '80', LOG_MAX_AGE_HOURS: '', LOG_MAX_ARCHIVES: '1' };
  await writeOrders(await startLog(env, { store, clock: () => at(0), compress }), 1, 5);
  expect(await store.list()).toEqual(['shop-000002.log.gz', 'shop.log']);
});
