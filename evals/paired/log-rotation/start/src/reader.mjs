import { parseLine } from './format.mjs';

export async function logLines(store, name) {
  if (!(await store.list()).includes(name)) return [];
  return String(await store.read(name)).split('\n').filter(Boolean);
}

export async function lastLines(store, name, count) {
  return (await logLines(store, name)).slice(-count);
}

export async function errorsByDay(store, name) {
  const days = {};
  for (const line of await logLines(store, name)) {
    const { time, level } = parseLine(line);
    if (level !== 'ERROR') continue;
    const day = time.toISOString().slice(0, 10);
    days[day] = (days[day] ?? 0) + 1;
  }
  return days;
}
