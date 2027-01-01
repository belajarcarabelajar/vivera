import { expect, test } from 'bun:test';
import { book, confirmation } from '../src/book.mjs';
import { freeSlots } from '../src/slots.mjs';
import { weekOverview } from '../src/week.mjs';

const day = ['09:00', '13:00'];
const base = { timeZone: 'Europe/Berlin', weekly: { 1: day, 2: day, 3: day, 4: day, 5: day } };
const cut = { name: 'Haircut', minutes: 60 };
const dye = { name: 'Dye', minutes: 60, bufferMinutes: 15 };
const NOW = '2026-02-27T10:00:00.000Z';
const at = (hour, date = '2026-03-02') => `${date}T${hour}:00.000Z`;
const slots = (date, { shop = {}, ...rest } = {}) =>
  freeSlots({ shop: { ...base, ...shop }, date, service: cut, bookings: [], now: NOW, ...rest });
const reserve = (start, { shop = {}, ...rest } = {}) =>
  book({ shop: { ...base, ...shop }, service: cut, start, customer: 'Ana', bookings: [], now: NOW, ...rest });
const old = (start, extra = {}) => ({ customer: 'Ben', service: 'Haircut', start, minutes: 60, ...extra });

test('closed dates and ranges have no slots', () => {
  const shop = { closedDays: ['2026-03-02', { from: '2026-03-03', to: '2026-03-05' }] };
  const counts = ['02', '03', '04', '05', '06'].map((d) => slots(`2026-03-${d}`, { shop }).length);
  expect(counts).toEqual([0, 0, 0, 0, 4]);
});

test('special hours replace the weekly hours and open a closed weekday', () => {
  const shop = { specialHours: { '2026-03-02': ['10:00', '12:00'], '2026-03-08': ['10:00', '11:00'] } };
  expect(slots('2026-03-02', { shop })).toEqual([at('09:00'), at('10:00')]);
  expect(slots('2026-03-08', { shop })).toEqual([at('09:00', '2026-03-08')]);
});

test('a closed day wins over special hours', () => {
  const shop = { closedDays: ['2026-03-02'], specialHours: { '2026-03-02': ['10:00', '12:00'] } };
  expect(slots('2026-03-02', { shop })).toEqual([]);
});

test('no slot overlaps a break and the others stay where they were', () => {
  expect(slots('2026-03-02', { shop: { breaks: [['10:30', '11:30']] } })).toEqual([at('08:00'), at('11:00')]);
});

test('slots follow the shop clock on the day the clocks change', () => {
  const shop = { weekly: { 0: ['09:00', '11:00'] } };
  expect(slots('2026-03-29', { shop })).toEqual([at('07:00', '2026-03-29'), at('08:00', '2026-03-29')]);
});

test('cleaning time after a booking blocks the next slot', () => {
  const { booking } = reserve(at('08:00'), { service: dye });
  expect(booking.bufferMinutes).toBe(15);
  expect(slots('2026-03-02', { bookings: [booking] })).toEqual([at('10:00'), at('11:00')]);
});

test('two hours of notice is enough and a minute less is too soon', () => {
  expect(slots('2026-03-02', { now: at('07:00') })[0]).toBe(at('09:00'));
  expect(reserve(at('09:00'), { now: at('07:00') }).ok).toBe(true);
  expect(reserve(at('09:00'), { now: at('07:01') })).toEqual({ ok: false, reason: 'too soon' });
});

test('day 60 can be booked and day 61 cannot', () => {
  expect(slots('2026-04-28')).toHaveLength(4);
  expect(slots('2026-04-29')).toEqual([]);
  expect(reserve(at('08:00', '2026-04-29'))).toEqual({ ok: false, reason: 'too far ahead' });
});

test('book says closed or taken', () => {
  const closed = { ok: false, reason: 'closed' };
  expect(reserve(at('08:00'), { shop: { closedDays: ['2026-03-02'] } })).toEqual(closed);
  expect(reserve(at('11:30'))).toEqual(closed);
  expect(reserve(at('09:00'), { shop: { breaks: [['10:30', '11:30']] } })).toEqual(closed);
  expect(reserve(at('08:00'), { bookings: [old(at('08:30'))] })).toEqual({ ok: false, reason: 'taken' });
});

test('slot labels show the clock of the given time zone', async () => {
  const { slotLabels } = await import('../src/slots.mjs');
  expect(slotLabels([at('08:00'), at('16:00')], 'America/Los_Angeles')).toEqual(['2026-03-02 00:00', '2026-03-02 08:00']);
  expect(slotLabels([at('16:00')], 'Asia/Tokyo')).toEqual(['2026-03-03 01:00']);
});

test('the confirmation adds the customer time only when it differs', () => {
  const text = (customerZone) => confirmation({ shop: base, booking: reserve(at('08:00'), { customerZone }).booking });
  expect(text('Asia/Tokyo')).toBe('Ana, see you on 2026-03-02 09:00 (your time: 2026-03-02 17:00).');
  expect(text('Europe/Paris')).toBe('Ana, see you on 2026-03-02 09:00.');
});

test('the front desk can still book between two slots', () => {
  expect(reserve(at('08:10')).ok).toBe(true);
});

test('a cancelled booking does not block book', () => {
  expect(reserve(at('08:00'), { bookings: [old(at('08:00'), { status: 'cancelled' })] }).ok).toBe(true);
});

test('a new booking leaves room for its own cleaning before the next one', () => {
  const bookings = [old(at('09:00'))];
  expect(slots('2026-03-02', { service: dye, bookings })).toEqual([at('10:00'), at('11:00')]);
  expect(reserve(at('08:00'), { service: dye, bookings })).toEqual({ ok: false, reason: 'taken' });
});

test('the week overview follows closed days and special hours', () => {
  const shop = { ...base, closedDays: ['2026-03-03'], specialHours: { '2026-03-08': ['09:00', '10:00'] } };
  const week = weekOverview({ shop, monday: '2026-03-02', service: cut, bookings: [], now: NOW });
  expect([week[0], week[1], week[6]]).toEqual(['2026-03-02 4 free', '2026-03-03 closed', '2026-03-08 1 free']);
});

test('days ahead are counted on the calendar of the shop', () => {
  const now = '2026-02-27T23:30:00.000Z';
  expect(slots('2026-04-29', { now })).toHaveLength(4);
  expect(slots('2026-04-30', { now })).toEqual([]);
});
