import { listArchives } from './archives.mjs';
import { parseLine } from './format.mjs';

export async function logLines(store, name, { decompress } = {}) {
  const parts = [];
  for (const { plain, packed } of await listArchives(store, name)) {
    if (packed) parts.push(await decompress(await store.read(packed)));
    else if (plain) parts.push(await store.read(plain));
  }
  if ((await store.list()).includes(name)) parts.push(await store.read(name));
  return parts.map(String).join('').split('\n').filter(Boolean);
}

export async function lastLines(store, name, count, options) {
  return (await logLines(store, name, options)).slice(-count);
}

export async function errorsByDay(store, name, options) {
  const days = {};
  for (const line of await logLines(store, name, options)) {
    const { time, level } = parseLine(line);
    if (level !== 'ERROR') continue;
    const day = time.toISOString().slice(0, 10);
    days[day] = (days[day] ?? 0) + 1;
  }
  return days;
}
