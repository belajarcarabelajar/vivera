import { formatMoney } from './money.mjs';
import { priceJob } from './prices.mjs';

export function slip(job) {
  const { lines, totalCents } = priceJob(job);
  return [
    `Job ${job.number}`,
    `Bike: ${job.bike}`,
    ...lines.map(({ name, cents }) => `${name}: ${formatMoney(cents)}`),
    `Total: ${formatMoney(totalCents)}`,
    '',
  ].join('\n');
}
