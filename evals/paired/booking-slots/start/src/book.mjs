import { overlaps } from './slots.mjs';
import { localText } from './zone.mjs';

export function book({ shop, service, start, customer, bookings, now }) {
  if (bookings.some((booking) => overlaps(booking, start, service.minutes))) return { ok: false, reason: 'taken' };
  return { ok: true, booking: { customer, service: service.name, start, minutes: service.minutes } };
}

export function confirmation({ shop, booking }) {
  return `${booking.customer}, see you on ${localText(booking.start, shop.timeZone)}.`;
}
