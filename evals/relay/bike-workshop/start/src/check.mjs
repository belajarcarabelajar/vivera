import { WORK } from './prices.mjs';

// The problems of a job in plain words, empty when it can go into the book.
export function checkJob(job) {
  const problems = [];
  if (!job.bike) problems.push('which bike is it');
  if (job.work.length === 0) problems.push('there is nothing to do');
  for (const key of job.work) if (!WORK[key]) problems.push(`unknown work "${key}"`);
  return problems;
}
