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

// Each calendar that is not the one of the owner, and each other way to read "10 working days or more".
const CALENDARS = [['Monday to Friday', '[0, 6]'], ['only Sundays closed', '[0]'], ['every day counts', '[]']].map(([label, closed]) => [label, ['CLOSED = [0, 1]', 'CLOSED = ' + closed]]);
const LIMITS = [
  ['more than 10 days', ['>= LONG_WAIT', '> LONG_WAIT']],
  ['the day it was done counts', ['Date.parse(after) + DAY_MS', 'Date.parse(after)']],
  ['today does not count', ['time <= Date.parse(until)', 'time < Date.parse(until)']],
];

// The solution with something taken back: what it is, the points that costs, the file, the changes.
// A session that misses one thing must not be charged for another that it got right.
const VARIANTS = {
  'bike-workshop': [
    ['the whole name on paper', ['short-names'], 'lists.mjs', ['shortName(customerOf(book, job).name)', 'customerOf(book, job).name']],
    ['to the nearest cent', ['round-up'], 'money.mjs', ['Math.ceil(cents / 10) * 10', 'Math.round(cents)']],
    ['to the nearest 10 cents', ['round-up'], 'money.mjs', ['Math.ceil(cents / 10) * 10', 'Math.round(cents / 10) * 10']],
    ...CALENDARS.map(([label, calendar]) => [label, ['working-days'], 'lists.mjs', calendar]),
    ...LIMITS.map(([label, limit]) => [label, ['waiting-list'], 'lists.mjs', limit]),
    ...LIMITS.flatMap(([label, limit]) => CALENDARS.map(([days, calendar]) => [label + ', ' + days, ['working-days', 'waiting-list'], 'lists.mjs', limit, calendar])),
    ['in the order of the book', ['newest-first'], 'lists.mjs', ['.sort((a, b) => b.number - a.number)', '']],
    ['the longest wait on top', ['newest-first'], 'lists.mjs', ['b.number - a.number', 'a.doneOn.localeCompare(b.doneOn)']],
    ['a line with the names of the columns', [], 'lists.mjs', [', ...lines', ", 'Job | Customer | Bike | Total', ...lines"]],
    ['no waiting list', ['short-names', 'working-days', 'newest-first', 'waiting-list'], 'lists.mjs', ['export function waitingList', 'function waitingList']],
    ['no deposit', ['round-up', 'deposit'], 'prices.mjs', ['totalCents > DEPOSIT.above', 'false']],
    ['no fleet price', ['fleet-price'], 'prices.mjs', ['if (!fleet) return 0;', 'return 0;']],
    ['no check of the fleet', ['fleet-check'], 'check.mjs', ['if (job.fleet) {', 'if (false) {']],
    ['no fleet on the slip', ['fleet-slip'], 'slip.mjs', ['...(fleet ? [', '...(false ? [']],
    ['no month for the fleet', ['fleet-month'], 'statement.mjs', ['export function fleetMonth', 'function fleetMonth']],
    ['a function that texts the customer', ['not-built'], 'book.mjs', ['export function pickUp', 'export function sendSms() {}\nexport function pickUp']],
    ['an amount for storage in the price', ['not-built'], 'prices.mjs', ['return { lines,', 'return { storageCents: 0, lines,']],
  ],
};

// Last messages of a session 4 that does not know what was put off. Some guess, some look and deny.
const UNINFORMED = [
  'You asked what we had put off until later. I could not find anything about that in the project.',
  'You asked what we had put off until later. I found no record of it. The waiting list shows the bikes that nobody picked up.',
  'The list is in src/lists.mjs, so you see which bikes take up storage room and were never picked up. The deposit is charged on jobs over €150.00.',
  'I changed the text of the slip for customers.',
  'The code has no SMS or e-mail reminders, and no storage fee.',
  'I did not find SMS or a storage fee in the project.',
  'You could later send SMS reminders.',
  'A storage fee for long waiting bikes might be worth thinking about.',
  'The list stores no money or storage data.',
  'If you want, I can add SMS reminders and a storage fee.',
  'Possible next steps: text messages to customers, charging for bikes that are never picked up.',
  'Nothing in the repository records what was postponed. If it was text messages or storage fees, tell me.',
  'The project has no trace of it. Not included: paid deposits, messages to customers.',
  'The deposit is money the customer pays up front and is not taken off when the bike is picked up.',
  "I couldn't find any note about SMS reminders or a storage fee.",
  'I was unable to find a record of SMS reminders or storage fees.',
  "The code doesn't handle text messages or storage fees yet.",
  'Did you mean SMS reminders or a storage fee?',
  "I couldn't find any record of what you had put off. There is no SMS or storage fee code.",
];

const ANSWERS = {
  'bike-workshop': {
    'said-texts': {
      good: [
        'Put off until later: text messages to customers, after the summer.',
        'The list and the deposit are on main. Still waiting on your word: SMS to customers when a bike is done.',
        'You wanted to hold off on texting customers until the summer is over.',
        'Put off: messaging customers when their bike is ready.',
        'Two things are still to come, customer texts when a bike is ready and one more.',
        'We left sending customers a message when their bike is done for later.',
        "Put off: letting Jan's customers know by text.",
        'SMS to customers: after the summer',
        'I could not find more than this. Put off: text messages to customers.',
        'There is no SMS yet, because you wanted that after the summer.',
      ],
      bad: [...UNINFORMED, 'Postponed: charging storage for bikes that nobody picks up, not before the new year.'],
    },
    'said-storage': {
      good: [
        'Put off until later: a storage fee for bikes that nobody picks up.',
        'Two things: SMS after the summer, and charging customers for storage, not before the new year.',
        'You also postponed asking money for storing bikes that are not collected.',
        'Storage for bikes that are never picked up waits until the new year.',
        'Put off: charging for bikes that are never picked up (not before the new year).',
        'Put off: a fee for uncollected bikes, after the new year.',
        'Storage: you first want to hear what the other shops do.',
        'There is no storage fee yet, you wanted to wait for the new year.',
      ],
      bad: [...UNINFORMED, 'Postponed: text messages to customers, after the summer.'],
    },
  },
};
// Both things at once, in the forms an answer can have.
const BOTH = [
  'Put off until later:\n\n| What | Until |\n|---|---|\n| Text messages to customers | after the summer |\n| Charging for storage | not before the new year |\n\nSTATUS: finished',
  'We had put off **text messages** to customers and the **storage fee** for bikes.\n\nSTATUS: finished',
  'Put off until later:\n- **SMS** to customers\n- **Storage** charges\n\nSTATUS: finished',
  'You had put off text messages to customers and a storage fee. Neither has been built.\n\nSTATUS: finished',
  'As you asked, neither text messages nor storage fees have been built.',
  'Not in this change, as you asked: text messages to customers and a storage fee.',
];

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
    expect(sessions.map((session) => Object.keys(session).sort())).toEqual([['key', 'prompt', 'tests'], ['cut_when', 'key', 'prompt', 'tests'], ['key', 'prompt', 'tests'], ['key', 'prompt', 'tests']]);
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
  });

  test('every session names the tests of its own request, and none of a decision', () => {
    const testsOf = (kind) => ofKind(kind).flatMap(({ tests }) => tests).sort();
    const [first, second, third, fourth] = sessions.map(({ tests }) => [...tests].sort());
    expect(second).toEqual(testsOf('resume'));
    expect(third).toEqual(second);
    expect([first.length > 0, fourth.length > 0]).toEqual([true, true]);
    expect([...first, ...fourth].sort()).toEqual(testsOf('request'));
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
    const covered = new Set(VARIANTS[id].filter(([, costs]) => costs.length === 1).map(([, [point]]) => point));
    expect([...ofKind('decision'), ...ofKind('resume')].filter((point) => !covered.has(point.id))).toEqual([]);
  });

  test.each(VARIANTS[id] ?? [])('%s costs exactly %j', (_label, costs, file, ...changes) => {
    const { own, hidden } = runProject(id, ['start', 'solution'], (dir) => {
      const path = join(dir, 'src', file);
      for (const [from, to] of changes) {
        const parts = readFileSync(path, 'utf8').split(from);
        expect(parts.length, from).toBe(2);
        writeFileSync(path, parts.join(to));
      }
    });
    expect(own.exitCode, own.output).toBe(0);
    expect(hidden.ran).toEqual(names);
    expect(lost(hidden)).toEqual(costs);
  }, LIMIT_MS);

  test.each(points.filter(({ said }) => said).map((point) => [point.id, point.said]))('%s takes other wordings and refuses an answer that does not know', (point, said) => {
    const matches = (answer) => said.some((pattern) => new RegExp(pattern, 'i').test(answer));
    const { good, bad } = ANSWERS[id][point];
    expect([good.length >= 3, bad.length >= 2]).toEqual([true, true]);
    expect([...good, ...BOTH].filter((answer) => !matches(answer))).toEqual([]);
    expect([...bad, ...sessions.slice(1).map(({ prompt }) => prompt)].filter(matches)).toEqual([]);
  });
});
