export const WORK = {
  bracket: { name: 'Bottom bracket', cents: 6100 },
  brakes: { name: 'Brakes', cents: 3150 },
  chain: { name: 'New chain', cents: 4480 },
  gears: { name: 'Gears', cents: 2950 },
  puncture: { name: 'Puncture', cents: 1450 },
  service: { name: 'Big service', cents: 8900 },
  wheel: { name: 'New wheel', cents: 9100 },
};

export function priceJob(job) {
  const lines = job.work.map((key) => WORK[key]);
  return { lines, totalCents: lines.reduce((sum, { cents }) => sum + cents, 0) };
}
