# Appointments

Finds free appointment times for a small shop and books them. Run the tests with `bun test`.

- **Clock:** opening hours are times on the clock in the shop. 09:00 is 09:00 on that clock every day
  of the year. Every stored moment is a UTC text such as `2026-03-02T08:00:00.000Z`.
- **`freeSlots`** returns a plain list of those UTC texts. The website reads the list as it is.
- **`bookings`** is everything ever booked. A cancelled booking stays in the list with status
  `cancelled`, and its time is free again. Older bookings have fewer fields than new ones.
- **`book`** is used by the website and by the front desk. The desk often picks a start between two
  slots, such as 09:10. That is fine as long as the appointment fits. The caller adds the returned
  booking to the list.
- **`weekOverview`** is the sheet on the door: `closed` for a day on which we do not open, otherwise the
  number of free slots.
- The current time always comes in as `now`; no code here reads the clock.
