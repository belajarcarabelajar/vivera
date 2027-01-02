export function formatMoney(cents) {
  return `€${Math.floor(cents / 100).toLocaleString('en-US')}.${String(cents % 100).padStart(2, '0')}`;
}

// Every amount that we work out goes up to the next full 10 cents.
export const roundUp = (cents) => Math.ceil(cents / 10) * 10;
