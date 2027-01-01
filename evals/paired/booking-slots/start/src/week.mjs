import { addDays, weekdayOf } from './dates.mjs';
import { freeSlots } from './slots.mjs';

export function weekOverview({ shop, monday, service, bookings, now }) {
  return [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(monday, i)).map((date) => {
    if (!shop.weekly[weekdayOf(date)]) return `${date} closed`;
    return `${date} ${freeSlots({ shop, date, service, bookings, now }).length} free`;
  });
}
