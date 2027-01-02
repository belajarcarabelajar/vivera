import { expect, test } from 'bun:test';
import { addJob, customerOf, finishJob, jobOf, pickUp } from '../src/book.mjs';
import { checkJob } from '../src/check.mjs';
import { exportJobs } from '../src/export.mjs';
import { priceJob } from '../src/prices.mjs';
import { slip } from '../src/slip.mjs';

const newBook = () => ({
  customers: [
    { id: 'c1', name: 'Ada Lovelace', phone: '555 0134' },
    { id: 'c2', name: 'Tom Berg', phone: '555 0177' },
  ],
  jobs: [
    { number: 1, customer: 'c1', bike: 'red Gazelle', work: ['brakes', 'puncture'], broughtOn: '2027-05-18' },
    { number: 2, customer: 'c2', bike: 'blue Trek', work: ['gears'], broughtOn: '2027-05-19' },
  ],
});

test('takes a job in under the next number', () => {
  const book = newBook();
  expect(addJob(book, { customer: 'c1', bike: 'folding bike', work: ['chain'], broughtOn: '2027-05-20' })).toBe(3);
  expect(customerOf(book, jobOf(book, 3)).name).toBe('Ada Lovelace');
});

test('follows a job until the bike is gone', () => {
  const book = newBook();
  finishJob(book, 2, '2027-05-20');
  pickUp(book, 2, '2027-05-21');
  expect(jobOf(book, 2)).toMatchObject({ doneOn: '2027-05-20', pickedUpOn: '2027-05-21' });
  expect(exportJobs(book)).toBe('job,done,total\n2,2027-05-20,2950\n');
});

test('names every problem of a job', () => {
  expect(checkJob(newBook().jobs[0])).toEqual([]);
  expect(checkJob({ bike: '', work: ['paint'] })).toEqual(['which bike is it', 'unknown work "paint"']);
  expect(checkJob({ bike: 'blue Trek', work: [] })).toEqual(['there is nothing to do']);
});

test('adds up the work and writes the slip', () => {
  const [job] = newBook().jobs;
  expect(priceJob(job).totalCents).toBe(4600);
  expect(slip(job)).toBe('Job 1\nBike: red Gazelle\nBrakes: €31.50\nPuncture: €14.50\nTotal: €46.00\n');
});
