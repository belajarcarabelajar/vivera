import { clockOf, minutesOf } from './dates.mjs';
import { openingHours } from './hours.mjs';
import { toInstant } from './zone.mjs';

const MINUTE = 60_000;

export function overlaps(booking, start, minutes) {
  const from = Date.parse(start);
  const booked = Date.parse(booking.start);
  return from < booked + booking.minutes * MINUTE && booked < from + minutes * MINUTE;
}

export function freeSlots({ shop, date, service, bookings, now }) {
  const hours = openingHours(shop, date);
  if (!hours) return [];
  const slots = [];
  for (let m = minutesOf(hours[0]); m + service.minutes <= minutesOf(hours[1]); m += service.minutes) {
    slots.push(toInstant(date, clockOf(m), shop.timeZone));
  }
  const active = bookings.filter((booking) => booking.status !== 'cancelled');
  return slots.filter((start) => start > now && !active.some((booking) => overlaps(booking, start, service.minutes)));
}
