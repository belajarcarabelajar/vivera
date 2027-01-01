// 'YYYY-MM-DD HH:MM' on the clock of a time zone.
export function localText(instant, timeZone) {
  const format = new Intl.DateTimeFormat('en-CA', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  });
  const part = Object.fromEntries(format.formatToParts(new Date(instant)).map(({ type, value }) => [type, value]));
  return `${part.year}-${part.month}-${part.day} ${part.hour}:${part.minute}`;
}

const offsetAt = (ms, timeZone) => Date.parse(`${localText(ms, timeZone).replace(' ', 'T')}:00Z`) - ms;

// The second look uses the offset at the moment itself, because the first guess can sit before a clock change.
export function toInstant(date, time, timeZone) {
  const wall = Date.parse(`${date}T${time}:00Z`);
  const guess = wall - offsetAt(wall, timeZone);
  return new Date(wall - offsetAt(guess, timeZone)).toISOString();
}
