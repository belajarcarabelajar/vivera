import { expect, test } from 'bun:test';
import { book, confirmation } from '../src/book.mjs';
import { freeSlots } from '../src/slots.mjs';
import { weekOverview } from '../src/week.mjs';

const shop = { timeZone: 'Europe/Berlin', weekly: { 1: ['09:00', '12:00'], 2: ['09:00', '12:00'] } };
const service = { name: 'Haircut', minutes: 60 };
const now = '2026-02-27T10:00:00.000Z';
const taken = { customer: 'Ben', service: 'Haircut', start: '2026-03-02T09:00:00.000Z', minutes: 60 };

test('a booked hour is not offered', () => {
  expect(freeSlots({ shop, date: '2026-03-02', service, bookings: [taken], now }))
    .toEqual(['2026-03-02T08:00:00.000Z', '2026-03-02T10:00:00.000Z']);
});

test('a cancelled hour is offered again', () => {
  const bookings = [{ ...taken, status: 'cancelled' }];
  expect(freeSlots({ shop, date: '2026-03-02', service, bookings, now })).toHaveLength(3);
});

test('a booked hour cannot be booked twice', () => {
  expect(book({ shop, service, start: taken.start, customer: 'Ana', bookings: [taken], now })).toEqual({ ok: false, reason: 'taken' });
});

test('the confirmation shows the time in the shop', () => {
  expect(confirmation({ shop, booking: taken })).toBe('Ben, see you on 2026-03-02 10:00.');
});

test('the week overview counts free slots and marks closed days', () => {
  const week = weekOverview({ shop, monday: '2026-03-02', service, bookings: [taken], now });
  expect(week.slice(0, 3)).toEqual(['2026-03-02 2 free', '2026-03-03 3 free', '2026-03-04 closed']);
});
