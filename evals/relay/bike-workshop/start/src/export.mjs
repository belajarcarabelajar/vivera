import { priceJob } from './prices.mjs';

// One row for every job that is done, amounts in cents.
export function exportJobs(book) {
  const rows = book.jobs.filter(({ doneOn }) => doneOn).map((job) => [job.number, job.doneOn, priceJob(job).totalCents].join(','));
  return ['job,done,total', ...rows, ''].join('\n');
}
