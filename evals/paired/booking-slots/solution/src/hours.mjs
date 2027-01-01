import { weekdayOf } from './dates.mjs';

const isClosed = (shop, date) => (shop.closedDays ?? [])
  .some((day) => (typeof day === 'string' ? day === date : day.from <= date && date <= day.to));

// [opening, closing] on the shop's clock, or null. shop.weekly is keyed by weekday, 0 is Sunday.
export function openingHours(shop, date) {
  if (isClosed(shop, date)) return null;
  return shop.specialHours?.[date] ?? shop.weekly[weekdayOf(date)] ?? null;
}
