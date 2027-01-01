import { roundUp } from './money.mjs';

export const WORK = {
  bracket: { name: 'Bottom bracket', cents: 6100 },
  brakes: { name: 'Brakes', cents: 3150 },
  chain: { name: 'New chain', cents: 4480 },
  gears: { name: 'Gears', cents: 2950 },
  puncture: { name: 'Puncture', cents: 1450 },
  service: { name: 'Big service', cents: 8900 },
  wheel: { name: 'New wheel', cents: 9100 },
};

export const FLEETS = {
  NSC: { name: 'Northside Couriers', centsOff: 400 },
  PLM: { name: 'Palmer Bakery', centsOff: 250 },
};
const DEPOSIT = { above: 15_000, share: 0.25 };

function fleetPrice({ fleet: code, work }) {
  const fleet = FLEETS[code];
  if (!fleet) return 0;
  return work.filter((key) => key !== 'puncture').length * fleet.centsOff;
}

export function priceJob(job) {
  const lines = job.work.map((key) => WORK[key]);
  const fleetCents = fleetPrice(job);
  const totalCents = lines.reduce((sum, { cents }) => sum + cents, 0) - fleetCents;
  const depositCents = totalCents > DEPOSIT.above ? roundUp(totalCents * DEPOSIT.share) : 0;
  return { lines, fleetCents, totalCents, depositCents };
}
