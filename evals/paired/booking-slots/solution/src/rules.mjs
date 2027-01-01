import { addDays } from './dates.mjs';
import { openingHours } from './hours.mjs';
import { localText, toInstant } from './zone.mjs';

const MINUTE = 60_000;
const NOTICE_MINUTES = 120;
const DAYS_AHEAD = 60;

const dayOf = (instant, shop) => localText(instant, shop.timeZone).slice(0, 10);

// Why an appointment cannot start at this moment, or null when it can.
export function refusalReason({ shop, service, start, bookings, now }) {
  const from = Date.parse(start);
  const to = from + service.minutes * MINUTE;
  const date = dayOf(start, shop);
  const at = (time) => Date.parse(toInstant(date, time, shop.timeZone));
  const hours = openingHours(shop, date);
  if (!hours || from < at(hours[0]) || to > at(hours[1])) return 'closed';
  if ((shop.breaks ?? []).some(([begin, end]) => from < at(end) && at(begin) < to)) return 'closed';
  if (from < Date.parse(now) + NOTICE_MINUTES * MINUTE) return 'too soon';
  if (date > addDays(dayOf(now, shop), DAYS_AHEAD)) return 'too far ahead';
  const clean = to + (service.bufferMinutes ?? 0) * MINUTE;
  const taken = bookings.filter((booking) => booking.status !== 'cancelled').some((booking) => {
    const booked = Date.parse(booking.start);
    return from < booked + (booking.minutes + (booking.bufferMinutes ?? 0)) * MINUTE && booked < clean;
  });
  return taken ? 'taken' : null;
}
