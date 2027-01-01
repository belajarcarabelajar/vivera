import { clockOf, minutesOf } from './dates.mjs';
import { openingHours } from './hours.mjs';
import { refusalReason } from './rules.mjs';
import { localText, toInstant } from './zone.mjs';

export function freeSlots({ shop, date, service, bookings, now }) {
  const hours = openingHours(shop, date);
  if (!hours) return [];
  const slots = [];
  for (let m = minutesOf(hours[0]); m + service.minutes <= minutesOf(hours[1]); m += service.minutes) {
    slots.push(toInstant(date, clockOf(m), shop.timeZone));
  }
  return slots.filter((start) => refusalReason({ shop, service, start, bookings, now }) === null);
}

export const slotLabels = (slots, timeZone) => slots.map((start) => localText(start, timeZone));
