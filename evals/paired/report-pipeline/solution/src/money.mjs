export function formatMoney(cents) {
  const amount = Math.abs(cents);
  return `${cents < 0 ? '-' : ''}€${Math.floor(amount / 100).toLocaleString('en-US')}.${String(amount % 100).padStart(2, '0')}`;
}
