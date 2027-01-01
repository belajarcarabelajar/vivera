import { refusalReason } from './rules.mjs';
import { localText } from './zone.mjs';

export function book({ shop, service, start, customer, customerZone, bookings, now }) {
  const reason = refusalReason({ shop, service, start, bookings, now });
  if (reason) return { ok: false, reason };
  const booking = { customer, service: service.name, start, minutes: service.minutes, bufferMinutes: service.bufferMinutes ?? 0 };
  return { ok: true, booking: customerZone ? { ...booking, customerZone } : booking };
}

export function confirmation({ shop, booking }) {
  const ours = localText(booking.start, shop.timeZone);
  const theirs = booking.customerZone ? localText(booking.start, booking.customerZone) : ours;
  return `${booking.customer}, see you on ${ours}${theirs === ours ? '' : ` (your time: ${theirs})`}.`;
}
