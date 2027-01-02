import { customerOf } from './book.mjs';
import { formatMoney } from './money.mjs';
import { priceJob } from './prices.mjs';

const CLOSED = [0, 1]; // Sunday and Monday
const LONG_WAIT = 10;
const DAY_MS = 86_400_000;

function workingDays(after, until) {
  let count = 0;
  for (let time = Date.parse(after) + DAY_MS; time <= Date.parse(until); time += DAY_MS) {
    if (!CLOSED.includes(new Date(time).getUTCDay())) count += 1;
  }
  return count;
}

// On paper a customer is never more than `Ada L.`.
function shortName(name) {
  const [first, ...rest] = name.split(' ');
  return rest.length ? `${first} ${rest.at(-1)[0]}.` : first;
}

export function waitingList(book, today) {
  const jobs = book.jobs
    .filter(({ doneOn, pickedUpOn }) => doneOn && !pickedUpOn && workingDays(doneOn, today) >= LONG_WAIT)
    .sort((a, b) => b.number - a.number);
  const lines = jobs.map((job) => [job.number, shortName(customerOf(book, job).name), job.bike, formatMoney(priceJob(job).totalCents)].join(' | '));
  return [`Waiting on ${today}`, ...lines, ''].join('\n');
}
