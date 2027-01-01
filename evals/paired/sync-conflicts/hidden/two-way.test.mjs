import { expect, test } from 'bun:test';
import { createNote, editNote, pinNote } from '../src/notes.mjs';
import { runSync } from '../src/run.mjs';
import { createStore } from '../src/store.mjs';
import { summary } from '../src/summary.mjs';
import { sync } from '../src/sync.mjs';

let minute = 0;
const clock = () => new Date(Date.UTC(2027, 0, 2, 8, minute++)).toISOString();
const view = (store) => Object.fromEntries(store.all().map(({ title, body }) => [title, body]));

// Two devices that have synced a note per title, with the title in lower case as its id.
function devices(...titles) {
  const app = { laptop: createStore(), phone: createStore(), state: {} };
  app.sync = (options) => {
    const result = sync({ laptop: app.laptop, phone: app.phone, state: app.state, clock, ...options });
    if (!options?.dryRun) app.state = JSON.parse(JSON.stringify(result.state));
    return result;
  };
  for (const title of titles) createNote(app.laptop, { id: title.toLowerCase(), title, body: 'text' }, clock);
  app.sync();
  return app;
}

function expectBoth({ laptop, phone }, notes) {
  expect(view(laptop)).toEqual(notes);
  expect(view(phone)).toEqual(notes);
}

test('deletes on both sides what one side deleted', () => {
  const app = devices('Plan', 'Menu', 'Trip');
  app.laptop.remove('plan');
  app.phone.remove('menu');
  expect(app.sync().deleted).toEqual(['menu', 'plan']);
  expectBoth(app, { Trip: 'text' });
});

test('brings a deleted note back when the other side edited it', () => {
  const app = devices('Plan', 'Menu');
  app.laptop.remove('plan');
  editNote(app.phone, 'plan', { body: 'new' }, clock);
  app.phone.remove('menu');
  editNote(app.laptop, 'menu', { title: 'Dinner' }, clock);
  expect(app.sync().deleted).toEqual([]);
  expectBoth(app, { Plan: 'new', Dinner: 'text' });
});

test('keeps a new title from one side and a new text from the other', () => {
  const app = devices('Plan');
  editNote(app.laptop, 'plan', { title: 'Trip' }, clock);
  editNote(app.phone, 'plan', { body: 'new' }, clock);
  expect(app.sync().conflicts).toEqual([]);
  expectBoth(app, { Trip: 'new' });
});

test('lets the newer title win, and the laptop when the times are equal', () => {
  const app = devices('Plan', 'Menu');
  const same = clock();
  editNote(app.laptop, 'plan', { title: 'Laptop plan' }, clock);
  editNote(app.phone, 'plan', { title: 'Phone plan' }, clock);
  editNote(app.phone, 'menu', { title: 'Phone menu' }, () => same);
  editNote(app.laptop, 'menu', { title: 'Laptop menu' }, () => same);
  expect(app.sync().conflicts).toEqual(['menu', 'plan']);
  expectBoth(app, { 'Phone plan': 'text', 'Laptop menu': 'text' });
});

test('keeps the text that lost in a conflict note', () => {
  const app = devices('Plan');
  editNote(app.phone, 'plan', { body: 'phone' }, clock);
  editNote(app.laptop, 'plan', { body: 'laptop' }, clock);
  expect(app.sync().conflicts).toEqual(['plan']);
  expectBoth(app, { Plan: 'laptop', 'Plan (conflict)': 'phone' });
});

test('numbers the new note from the phone when its title is taken', () => {
  const app = devices('Ideas (2)');
  createNote(app.laptop, { id: 'z', title: 'Ideas', body: 'laptop' }, clock);
  createNote(app.phone, { id: 'a', title: 'Ideas', body: 'phone' }, clock);
  app.sync();
  expectBoth(app, { 'Ideas (2)': 'text', Ideas: 'laptop', 'Ideas (3)': 'phone' });
});

test('changes nothing in a dry run', () => {
  const app = devices('Plan', 'Menu');
  app.laptop.remove('plan');
  editNote(app.phone, 'menu', { body: 'new' }, clock);
  const before = JSON.stringify([app.laptop.all(), app.phone.all(), app.state]);
  const said = [];
  let saved = JSON.stringify(app.state);
  runSync({ ...app, clock, dryRun: true, readState: () => saved, writeState: (text) => { saved = text; }, log: (line) => said.push(line) });
  expect(app.sync({ dryRun: true }).deleted).toEqual(['plan']);
  expect(JSON.stringify([app.laptop.all(), app.phone.all(), JSON.parse(saved)])).toBe(before);
  expect(said).toEqual(['1 copied, 1 deleted']);
});

test('sums up what happened and leaves out what did not', () => {
  expect(summary({ copied: ['a', 'b'], deleted: ['c'], conflicts: ['a'] })).toBe('2 copied, 1 deleted, 1 conflict');
  expect(summary({ copied: [], deleted: [], conflicts: ['a', 'b'] })).toBe('2 conflicts');
  expect(summary({ copied: [], deleted: [], conflicts: [] })).toBe('Already up to date');
});

test('sees no conflict when both sides made the same change', () => {
  const app = devices('Plan');
  for (const store of [app.laptop, app.phone]) editNote(store, 'plan', { body: 'same' }, clock);
  expect(app.sync().conflicts).toEqual([]);
  expectBoth(app, { Plan: 'same' });
});

test('carries over two notes that swapped titles', () => {
  const app = devices('Plan', 'Menu');
  const [plan, menu] = ['plan', 'menu'].map((id) => app.laptop.get(id));
  app.laptop.write({ put: [{ ...plan, title: 'Menu', editedAt: clock() }, { ...menu, title: 'Plan', editedAt: clock() }] });
  app.sync();
  expect(['plan', 'menu'].map((id) => app.phone.get(id).title)).toEqual(['Menu', 'Plan']);
});

test('treats titles that differ only in capitals as the same', () => {
  const app = devices();
  createNote(app.laptop, { id: 'z', title: 'Shopping', body: 'laptop' }, clock);
  createNote(app.phone, { id: 'a', title: 'shopping', body: 'phone' }, clock);
  app.sync();
  expectBoth(app, { Shopping: 'laptop', 'shopping (2)': 'phone' });
});

test('leaves pins alone and does not count them as an edit', () => {
  const app = devices('Plan', 'Menu');
  pinNote(app.phone, 'plan', true);
  pinNote(app.phone, 'menu', true);
  editNote(app.laptop, 'plan', { body: 'new' }, clock);
  app.laptop.remove('menu');
  app.sync();
  expectBoth(app, { Plan: 'new' });
  expect([app.laptop, app.phone].map((store) => store.get('plan').pinned)).toEqual([false, true]);
});

test('deletes nothing with a state file from before', () => {
  const app = devices();
  createNote(app.laptop, { id: 'a', title: 'Plan', body: 'laptop' }, clock);
  createNote(app.phone, { id: 'b', title: 'Menu', body: 'phone' }, clock);
  app.state = { lastSync: clock() };
  app.sync();
  expectBoth(app, { Plan: 'laptop', Menu: 'phone' });
});

test('writes to neither side when nothing changed since the last sync', () => {
  const app = devices('Plan', 'Menu');
  editNote(app.laptop, 'plan', { title: 'Trip' }, clock);
  editNote(app.phone, 'plan', { body: 'new' }, clock);
  app.laptop.remove('menu');
  app.sync();
  const before = [app.laptop.revision(), app.phone.revision()];
  app.sync();
  expect([app.laptop.revision(), app.phone.revision()]).toEqual(before);
});

test('can run again after the phone dropped out', () => {
  const app = devices('Plan', 'Menu', 'Trip');
  editNote(app.laptop, 'plan', { body: 'new' }, clock);
  app.phone.remove('menu');
  editNote(app.phone, 'trip', { title: 'Journey' }, clock);
  const fail = () => { throw new Error('no connection'); };
  expect(() => app.sync({ phone: { ...app.phone, write: fail, put: fail, remove: fail } })).toThrow('no connection');
  app.sync();
  expectBoth(app, { Plan: 'new', Journey: 'text' });
});

test('keeps an earlier conflict note when the same note clashes again', () => {
  const app = devices('Plan');
  for (const round of ['first', 'second']) {
    editNote(app.phone, 'plan', { body: `phone ${round}` }, clock);
    editNote(app.laptop, 'plan', { body: `laptop ${round}` }, clock);
    app.sync();
  }
  expectBoth(app, { Plan: 'laptop second', 'Plan (conflict)': 'phone first', 'Plan (conflict) (2)': 'phone second' });
});
