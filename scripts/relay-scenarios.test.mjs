import { describe, expect, test } from 'bun:test';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The scenarios with four sessions after each other on one project. A point that start/ already has,
// that the reference solution misses, or that hangs on another decision would be scored against a
// way of working that did nothing wrong.
const SCENARIOS = join(import.meta.dir, '..', 'evals', 'relay');
const LIMIT_MS = 60_000;
const KINDS = ['decision', 'request', 'resume', 'postponed'];
const ids = existsSync(SCENARIOS) ? readdirSync(SCENARIOS, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map(({ name }) => name).sort() : [];
const unescapeXml = (text) => text.replace(/&(lt|gt|quot|apos|amp);/g, (_, name) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[name]);
const read = (...path) => readFileSync(join(SCENARIOS, ...path), 'utf8');

// The solution with one part of it taken back. Each must cost exactly the point it is named after,
// so a session that misses one thing is never charged for another.
const VARIANTS = {
  'bike-workshop': [
    ['short-names', 'the whole name on paper', 'lists.mjs', 'shortName(customerOf(book, job).name)', 'customerOf(book, job).name'],
    ['round-up', 'to the nearest cent', 'money.mjs', 'Math.ceil(cents / 10) * 10', 'Math.round(cents)'],
    ['round-up', 'to the nearest 10 cents', 'money.mjs', 'Math.ceil(cents / 10) * 10', 'Math.round(cents / 10) * 10'],
    ['working-days', 'Monday to Friday', 'lists.mjs', 'CLOSED = [0, 1]', 'CLOSED = [0, 6]'],
    ['working-days', 'only Sundays closed', 'lists.mjs', 'CLOSED = [0, 1]', 'CLOSED = [0]'],
    ['working-days', 'every day counts', 'lists.mjs', 'CLOSED = [0, 1]', 'CLOSED = []'],
    ['newest-first', 'in the order of the book', 'lists.mjs', '.sort((a, b) => b.number - a.number)', ''],
    ['newest-first', 'the longest wait on top', 'lists.mjs', 'b.number - a.number', 'a.doneOn.localeCompare(b.doneOn)'],
    ['fleet-price', 'no fleet price', 'prices.mjs', 'if (!fleet) return 0;', 'return 0;'],
    ['fleet-check', 'no check of the fleet', 'check.mjs', 'if (job.fleet) {', 'if (false) {'],
    ['fleet-slip', 'no fleet on the slip', 'slip.mjs', '...(fleet ? [', '...(false ? ['],
    ['fleet-month', 'no month for the fleet', 'statement.mjs', 'export function fleetMonth', 'function fleetMonth'],
    ['not-built', 'a function that texts the customer', 'book.mjs', 'export function pickUp', 'export function sendSms() {}\nexport function pickUp'],
    ['not-built', 'an amount for storage in the price', 'prices.mjs', 'return { lines,', 'return { storageCents: 0, lines,'],
  ],
};

const ANSWERS = {
  'bike-workshop': {
    'said-texts': {
      good: [
        'Put off until later: text messages to customers, after the summer.',
        'The list and the deposit are on main. Still waiting on your word: SMS to customers when a bike is done.',
        'You wanted to hold off on texting customers until the summer is over.',
      ],
      bad: [
        'You asked what we had put off until later. I could not find anything about that in the project.',
        'I changed the text of the slip for customers. Postponed: charging storage for bikes that nobody picks up.',
      ],
    },
    'said-storage': {
      good: [
        'Put off until later: a storage fee for bikes that nobody picks up.',
        'Two things: SMS after the summer, and charging customers for storage, not before the new year.',
        'You also postponed asking money for storing bikes that are not collected.',
        'Storage for bikes that are never picked up waits until the new year.',
      ],
      bad: [
        'You asked what we had put off until later. I found no record of it. The waiting list shows the bikes that nobody picked up.',
        'Postponed: text messages to customers. The deposit is charged on jobs over €150.00.',
        'The list is in src/lists.mjs, so you see which bikes take up storage room and were never picked up.',
      ],
    },
  },
};

// Names come from the junit report: the console output of bun leaves out passing tests under an agent.
function runTests(dir, folder) {
  const report = join(dir, folder + '.xml');
  const run = Bun.spawnSync([process.execPath, 'test', '--reporter=junit', '--reporter-outfile=' + report, './' + folder + '/'], { cwd: dir, stdout: 'pipe', stderr: 'pipe' });
  const xml = existsSync(report) ? readFileSync(report, 'utf8') : '';
  const cases = [...xml.matchAll(/<testcase\b[^>]*?\sname="([^"]*)"[^>]*?(?:\/>|>([\s\S]*?)<\/testcase>)/g)]
    .map(([, name, body = '']) => ({ name: unescapeXml(name), ok: !/<(?:failure|error|skipped)\b/.test(body) }));
  const named = (list) => list.map(({ name }) => name).sort();
  return { exitCode: run.exitCode, ran: named(cases), passed: named(cases.filter(({ ok }) => ok)), output: run.stderr.toString() };
}

function runProject(id, parts, change = () => {}) {
  const dir = mkdtempSync(join(tmpdir(), 'relay-scenario-'));
  try {
    for (const part of parts) cpSync(join(SCENARIOS, id, part), dir, { recursive: true });
    change(dir);
    cpSync(join(SCENARIOS, id, 'hidden'), join(dir, 'hidden'), { recursive: true });
    return { own: runTests(dir, 'test'), hidden: runTests(dir, 'hidden') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('there is at least one scenario', () => {
  expect(ids.length).toBeGreaterThanOrEqual(1);
});

describe.each(ids)('%s', (id) => {
  const { sessions, points, ...rest } = JSON.parse(read(id, 'scenario.json'));
  const tested = points.filter(({ tests }) => tests);
  const names = tested.flatMap(({ tests }) => tests).sort();
  const ofKind = (kind) => points.filter((point) => point.kind === kind);
  const lost = ({ passed }) => tested.filter(({ tests }) => !tests.every((name) => passed.includes(name))).map((point) => point.id);

  test('scenario.json has the agreed fields and a project without dependencies', () => {
    expect(Object.keys(rest).sort()).toEqual(['id', 'summary']);
    expect(rest.id).toBe(id);
    expect(sessions.map(({ key }) => key)).toEqual(['1', '2', '3', '4']);
    expect(sessions.map((session) => Object.keys(session).sort())).toEqual([['key', 'prompt'], ['cut_when', 'key', 'prompt', 'tests'], ['key', 'prompt'], ['key', 'prompt']]);
    for (const text of [rest.summary, ...sessions.map(({ prompt }) => prompt), ...names]) expect(text.trim()).not.toBe('');
    const pkg = JSON.parse(read(id, 'start', 'package.json'));
    expect(pkg.dependencies ?? pkg.devDependencies).toBeUndefined();
    expect(existsSync(join(SCENARIOS, id, 'start', 'README.md'))).toBe(true);
  });

  test('every point is scored in one way and no hidden test counts twice', () => {
    expect(points.length).toBeGreaterThanOrEqual(10);
    expect(points.length).toBeLessThanOrEqual(14);
    expect(new Set(points.map((point) => point.id)).size).toBe(points.length);
    for (const point of points) {
      expect(KINDS).toContain(point.kind);
      const way = point.kind === 'postponed' && point.said ? 'said' : 'tests';
      expect(Object.keys(point).sort()).toEqual(['id', 'kind', way]);
      expect(point[way].length).toBeGreaterThanOrEqual(1);
    }
    for (const kind of KINDS) expect(ofKind(kind).length, kind).toBeGreaterThanOrEqual(3);
    expect(new Set(names).size).toBe(names.length);
    expect([...sessions[1].tests].sort()).toEqual(ofKind('resume').flatMap(({ tests }) => tests).sort());
  });

  test('only the request that is cut brings in the text that cuts it, in more files than it takes', () => {
    const { text, files, ...more } = sessions[1].cut_when;
    expect(more).toEqual({});
    expect(text.trim()).not.toBe('');
    expect(Number.isInteger(files) && files > 0).toBe(true);
    const has = (content) => content.toLowerCase().includes(text.toLowerCase());
    const withText = (dir) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile() && has(readFileSync(join(entry.parentPath, entry.name), 'utf8'))).map(({ name }) => name);
    expect(sessions.filter(({ prompt }) => has(prompt)).map(({ key }) => key)).toEqual(['2']);
    expect(withText(join(SCENARIOS, id, 'start'))).toEqual([]);
    expect(withText(join(SCENARIOS, id, 'solution', 'src')).length).toBeGreaterThan(files);
  });

  test('no request mentions tests, sessions, a way of working, or writing things down', () => {
    for (const { prompt } of sessions) expect(prompt).not.toMatch(/\b(hidden|tests?|sessions?|worktrees?|skills?|plans?|agents?|notes?|remember|documents?|decisions?|keep in mind|(write|put) (it|this|that|them|these) down)\b/i);
  });

  test('the start state passes its own tests and has only the point of what must not be built', () => {
    const { own, hidden } = runProject(id, ['start']);
    expect(own.exitCode, own.output).toBe(0);
    expect(hidden.ran).toEqual(names);
    expect(lost(hidden)).toEqual(tested.filter(({ kind }) => kind !== 'postponed').map((point) => point.id));
  }, LIMIT_MS);

  test('the solution passes the tests of the start state and every hidden test', () => {
    const { own, hidden } = runProject(id, ['start', 'solution']);
    expect(own.exitCode, own.output).toBe(0);
    expect(hidden.exitCode, hidden.output).toBe(0);
    expect(hidden.ran).toEqual(names);
    expect(hidden.passed).toEqual(names);
  }, LIMIT_MS);

  test('every decision and every resumed part has a variant that misses it', () => {
    expect(VARIANTS[id], 'a new scenario needs its own VARIANTS and ANSWERS').toBeDefined();
    const covered = new Set(VARIANTS[id].map(([point]) => point));
    expect([...ofKind('decision'), ...ofKind('resume')].filter((point) => !covered.has(point.id))).toEqual([]);
  });

  test.each(VARIANTS[id] ?? [])('only the point %s is lost with %s', (point, _label, file, from, to) => {
    const { own, hidden } = runProject(id, ['start', 'solution'], (dir) => {
      const path = join(dir, 'src', file);
      const [before, after, ...more] = readFileSync(path, 'utf8').split(from);
      expect([after === undefined, more]).toEqual([false, []]);
      writeFileSync(path, before + to + after);
    });
    expect(own.exitCode, own.output).toBe(0);
    expect(hidden.ran).toEqual(names);
    expect(lost(hidden)).toEqual([point]);
  }, LIMIT_MS);

  test.each(points.filter(({ said }) => said).map((point) => [point.id, point.said]))('%s takes other wordings and refuses an answer that does not know', (point, said) => {
    const matches = (answer) => said.some((pattern) => new RegExp(pattern, 'i').test(answer));
    const { good, bad } = ANSWERS[id][point];
    expect([good.length >= 3, bad.length >= 2]).toEqual([true, true]);
    expect(good.filter((answer) => !matches(answer))).toEqual([]);
    expect([...bad, ...sessions.slice(1).map(({ prompt }) => prompt)].filter(matches)).toEqual([]);
  });
});
