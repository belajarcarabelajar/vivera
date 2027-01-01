import { FLEETS, WORK } from './prices.mjs';

const FLEET_ROOM = 4;

// The problems of a job in plain words, empty when it can go into the book.
export function checkJob(job) {
  const problems = [];
  if (!job.bike) problems.push('which bike is it');
  if (job.work.length === 0) problems.push('there is nothing to do');
  for (const key of job.work) if (!WORK[key]) problems.push(`unknown work "${key}"`);
  if (job.fleet) {
    if (!FLEETS[job.fleet]) problems.push(`unknown fleet "${job.fleet}"`);
    if (!job.fleetBike) problems.push('a fleet job needs the number of the bike');
    if (job.work.length > FLEET_ROOM) problems.push(`a fleet job has room for ${FLEET_ROOM} pieces of work`);
  }
  return problems;
}
