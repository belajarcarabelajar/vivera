import { FLEETS, WORK } from './prices.mjs';

export function fleetMonth(book, code, month) {
  const jobs = book.jobs.filter(({ fleet, doneOn }) => fleet === code && doneOn?.startsWith(month));
  const counts = new Map();
  for (const key of jobs.flatMap(({ work }) => work)) counts.set(WORK[key].name, (counts.get(WORK[key].name) ?? 0) + 1);
  const lines = [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([name, count]) => `${name}: ${count}`);
  return [`${FLEETS[code].name} ${month}`, ...(jobs.length ? [`Jobs: ${jobs.length}`, ...lines] : ['No jobs this month']), ''].join('\n');
}
