export function addJob(book, job) {
  const number = Math.max(0, ...book.jobs.map((other) => other.number)) + 1;
  book.jobs.push({ ...job, number });
  return number;
}

export const jobOf = (book, number) => book.jobs.find((job) => job.number === number);
export const customerOf = (book, job) => book.customers.find(({ id }) => id === job.customer);

export function finishJob(book, number, day) {
  jobOf(book, number).doneOn = day;
}

export function pickUp(book, number, day) {
  jobOf(book, number).pickedUpOn = day;
}
