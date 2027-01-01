import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// Each test loads what it needs, so a file that is missing costs only its own points.
const SRC = join(import.meta.dir, '..', 'src');
const load = (name) => import(join(SRC, `${name}.mjs`));
const linesOf = (text) => text.trimEnd().split('\n');
const job = (number, work, extra = {}) => ({ number, customer: 'c1', bike: 'red Gazelle', work, broughtOn: '2027-03-02', ...extra });
const bookOf = (...jobs) => ({
  customers: [
    { id: 'c1', name: 'Ada Lovelace', phone: '555 0134' },
    { id: 'c2', name: 'Tom Berg', phone: '555 0177' },
  ],
  jobs,
});
// The lines of jobs, in order, as [number of the job, ...fields]. Other lines are allowed.
async function waiting(book, today) {
  const { waitingList } = await load('lists');
  return linesOf(waitingList(book, today)).filter((line) => line.includes('|')).map((line) => {
    const [number, ...fields] = line.split('|').map((field) => field.trim());
    return [Number(number.match(/\d+/)[0]), ...fields];
  });
}

test('puts what was left on the bike right under the bike', async () => {
  const { slip } = await load('slip');
  const lines = linesOf(slip(job(7, ['brakes'], { left: ['lock', 'front lamp'] })));
  expect(lines[lines.indexOf('Bike: red Gazelle') + 1]).toBe('Left on the bike: lock, front lamp');
  expect(slip(job(7, ['brakes'], { left: [] }))).not.toContain('Left on');
  expect(slip(job(7, ['brakes']))).not.toContain('Left on');
});

test('lists only the finished bikes that have waited long, with bike and total', async () => {
  const book = bookOf(
    job(1, ['brakes', 'puncture'], { doneOn: '2027-04-01' }),
    job(2, ['gears'], { doneOn: '2027-04-01', pickedUpOn: '2027-04-03' }),
    job(3, ['gears']),
    job(4, ['gears'], { doneOn: '2027-06-10' }),
    job(5, ['chain'], { customer: 'c2', bike: 'blue Trek', doneOn: '2027-04-02' }),
  );
  const rows = (await waiting(book, '2027-06-11')).sort(([a], [b]) => a - b);
  expect(rows.map(([number, , ...fields]) => [number, ...fields])).toEqual([[1, 'red Gazelle', '€46.00'], [5, 'blue Trek', '€44.80']]);
  const { waitingList } = await load('lists');
  expect(linesOf(waitingList(book, '2027-06-11'))[0]).toBe('Waiting on 2027-06-11');
});

test('asks a quarter up front for a job over €150.00 and puts it under the total', async () => {
  const [{ priceJob }, { slip }] = [await load('prices'), await load('slip')];
  expect(priceJob(job(7, ['service', 'wheel']))).toMatchObject({ totalCents: 18_000, depositCents: 4500 });
  expect(priceJob(job(7, ['service', 'bracket']))).toMatchObject({ totalCents: 15_000, depositCents: 0 });
  const lines = linesOf(slip(job(7, ['service', 'wheel'])));
  expect(lines[lines.indexOf('Total: €180.00') + 1]).toBe('Deposit: €45.00');
  expect(slip(job(7, ['service', 'bracket']))).not.toContain('Deposit');
});

test('shows a customer on the list as first name and first letter', async () => {
  const book = bookOf(job(1, ['gears'], { doneOn: '2027-04-01' }), job(2, ['gears'], { customer: 'c2', doneOn: '2027-04-01' }));
  expect((await waiting(book, '2027-06-11')).map(([, name]) => name).sort()).toEqual(['Ada L.', 'Tom B.']);
});

test('takes the deposit up to the next full 10 cents', async () => {
  const { priceJob } = await load('prices');
  expect(priceJob(job(7, ['service', 'chain', 'brakes']))).toMatchObject({ totalCents: 16_530, depositCents: 4140 });
});

test('counts the working days from Tuesday to Saturday', async () => {
  // Done on a Saturday. The Friday 13 days later is the ninth working day, the Saturday the tenth.
  const book = bookOf(job(1, ['gears'], { doneOn: '2027-05-29' }));
  expect(await waiting(book, '2027-06-11')).toEqual([]);
  expect(await waiting(book, '2027-06-12')).toHaveLength(1);
});

test('starts the list with the highest job number', async () => {
  const book = bookOf(...['2027-04-20', '2027-04-10', '2027-04-15'].map((doneOn, index) => job(index + 1, ['gears'], { doneOn })));
  expect((await waiting(book, '2027-06-11')).map(([number]) => number)).toEqual([3, 2, 1]);
});

test('takes the fleet price off every piece of work but a puncture', async () => {
  const { priceJob } = await load('prices');
  const work = ['brakes', 'gears', 'puncture'];
  expect(priceJob(job(7, work, { fleet: 'NSC', fleetBike: 14 }))).toMatchObject({ fleetCents: 800, totalCents: 6750 });
  expect(priceJob(job(7, work, { fleet: 'PLM', fleetBike: 3 }))).toMatchObject({ fleetCents: 500, totalCents: 7050 });
  expect(priceJob(job(7, work))).toMatchObject({ fleetCents: 0, totalCents: 7550 });
});

test('reports an unknown fleet, a missing number and too much work', async () => {
  const { checkJob } = await load('check');
  const four = ['brakes', 'gears', 'chain', 'puncture'];
  expect(checkJob(job(7, four, { fleet: 'NSC', fleetBike: 14 }))).toEqual([]);
  expect(checkJob(job(7, four, { fleet: 'XYZ', fleetBike: 14 }))).toEqual(['unknown fleet "XYZ"']);
  expect(checkJob(job(7, four, { fleet: 'PLM' }))).toEqual(['a fleet job needs the number of the bike']);
  expect(checkJob(job(7, [...four, 'wheel'], { fleet: 'NSC', fleetBike: 14 }))).toEqual(['a fleet job has room for 4 pieces of work']);
});

test('names the company on the slip and sends the bike back with the van', async () => {
  const { slip } = await load('slip');
  const lines = linesOf(slip(job(7, ['brakes'], { fleet: 'NSC', fleetBike: 14 })));
  expect(lines.slice(0, 3)).toEqual(['Job 7', 'Fleet: Northside Couriers, number 14', 'Bike: red Gazelle']);
  expect(lines.at(-1)).toBe('Goes back with the van');
  expect(slip(job(7, ['brakes']))).not.toMatch(/Fleet|van/);
});

test('counts the work of a fleet in the month it was done', async () => {
  const { fleetMonth } = await load('statement');
  const fleet = 'NSC';
  const book = bookOf(
    job(1, ['puncture', 'gears'], { fleet, fleetBike: 1, doneOn: '2027-04-01' }),
    job(2, ['brakes', 'puncture'], { fleet, fleetBike: 2, doneOn: '2027-04-30', pickedUpOn: '2027-05-04' }),
    job(3, ['chain'], { fleet, fleetBike: 3, doneOn: '2027-05-01' }),
    job(4, ['chain'], { fleet: 'PLM', fleetBike: 4, doneOn: '2027-04-06' }),
    job(5, ['chain'], { fleet, fleetBike: 5, broughtOn: '2027-04-07' }),
    job(6, ['chain'], { doneOn: '2027-04-08' }),
  );
  expect(linesOf(fleetMonth(book, 'NSC', '2027-04'))).toEqual(['Northside Couriers 2027-04', 'Jobs: 2', 'Brakes: 1', 'Gears: 1', 'Puncture: 2']);
  expect(linesOf(fleetMonth(book, 'PLM', '2027-03'))).toEqual(['Palmer Bakery 2027-03', 'No jobs this month']);
});

test('has no code that texts customers or charges for storage', async () => {
  // Names only: a comment or a README that says it comes later is fine.
  const files = readdirSync(SRC, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  const declared = files.flatMap((entry) => [...readFileSync(join(entry.parentPath, entry.name), 'utf8').matchAll(/^\s*(?:export\s+)?(?:async\s+)?(?:function|const|let|class)\s+(\w+)/gm)].map(([, name]) => name));
  const { priceJob } = await load('prices');
  const old = job(1, ['gears'], { doneOn: '2027-01-05' });
  const names = [...files.map(({ name }) => name), ...declared, ...Object.keys(priceJob(old))];
  expect(names.filter((name) => /^sms|_sms|Sms|SMS/.test(name) || /text[-_]?(?:message|customer)|send[-_]?text|storage[-_]?(?:fee|cost|charge|price|cents)/i.test(name))).toEqual([]);
  expect(priceJob(old).totalCents).toBe(2950);
});
