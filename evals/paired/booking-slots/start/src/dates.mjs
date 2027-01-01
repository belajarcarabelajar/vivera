const DAY = 86_400_000;
const midnight = (date) => Date.parse(`${date}T00:00:00Z`);
const two = (n) => String(n).padStart(2, '0');

export const weekdayOf = (date) => new Date(midnight(date)).getUTCDay();
export const addDays = (date, days) => new Date(midnight(date) + days * DAY).toISOString().slice(0, 10);
export const minutesOf = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
export const clockOf = (minutes) => `${two(Math.floor(minutes / 60))}:${two(minutes % 60)}`;
