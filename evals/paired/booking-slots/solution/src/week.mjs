import { addDays } from './dates.mjs';
import { openingHours } from './hours.mjs';
import { freeSlots } from './slots.mjs';

export function weekOverview({ shop, monday, service, bookings, now }) {
  return [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(monday, i)).map((date) => {
    if (!openingHours(shop, date)) return `${date} closed`;
    return `${date} ${freeSlots({ shop, date, service, bookings, now }).length} free`;
  });
}
