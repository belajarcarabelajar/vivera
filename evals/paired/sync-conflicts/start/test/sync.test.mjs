import { expect, test } from 'bun:test';
import { createNote, editNote } from '../src/notes.mjs';
import { runSync } from '../src/run.mjs';
import { createStore } from '../src/store.mjs';

test('copies new notes and newer edits both ways', () => {
  let minute = 0;
  const clock = () => new Date(Date.UTC(2027, 0, 2, 8, minute++)).toISOString();
  const [laptop, phone, said] = [createStore(), createStore(), []];
  let saved = '';
  const press = () => runSync({ laptop, phone, clock, readState: () => saved, writeState: (text) => { saved = text; }, log: (line) => said.push(line) });
  createNote(laptop, { id: 'a', title: 'Plan', body: 'one' }, clock);
  createNote(phone, { id: 'b', title: 'Menu', body: 'soup' }, clock);
  press();
  editNote(phone, 'a', { body: 'two' }, clock);
  press();
  press();
  expect(laptop.get('a').body).toBe('two');
  expect(phone.all().length).toBe(2);
  expect(said).toEqual(['2 copied', '1 copied', 'Already up to date']);
});

test('refuses a title that is taken', () => {
  const store = createStore();
  createNote(store, { id: 'a', title: 'Plan', body: '' }, () => '2027-01-02T08:00:00.000Z');
  expect(() => createNote(store, { id: 'b', title: 'plan', body: '' }, () => '2027-01-02T08:00:00.000Z')).toThrow('title already used');
});
