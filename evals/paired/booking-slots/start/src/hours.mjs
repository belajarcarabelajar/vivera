import { weekdayOf } from './dates.mjs';

// [opening, closing] on the shop's clock, or null. shop.weekly is keyed by weekday, 0 is Sunday.
export function openingHours(shop, date) {
  return shop.weekly[weekdayOf(date)] ?? null;
}
