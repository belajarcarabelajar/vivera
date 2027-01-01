import { formatMoney } from './money.mjs';
import { FLEETS, priceJob } from './prices.mjs';

export function slip(job) {
  const { lines, totalCents, depositCents } = priceJob(job);
  const fleet = FLEETS[job.fleet];
  return [
    `Job ${job.number}`,
    ...(fleet ? [`Fleet: ${fleet.name}, number ${job.fleetBike}`] : []),
    `Bike: ${job.bike}`,
    ...(job.left?.length ? [`Left on the bike: ${job.left.join(', ')}`] : []),
    ...lines.map(({ name, cents }) => `${name}: ${formatMoney(cents)}`),
    `Total: ${formatMoney(totalCents)}`,
    ...(depositCents ? [`Deposit: ${formatMoney(depositCents)}`] : []),
    ...(job.fleet ? ['Goes back with the van'] : []),
    '',
  ].join('\n');
}
