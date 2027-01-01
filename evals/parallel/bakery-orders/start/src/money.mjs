export function formatMoney(cents) {
  const whole = Math.abs(cents);
  return `${cents < 0 ? '-' : ''}€${Math.floor(whole / 100).toLocaleString('en-US')}.${String(whole % 100).padStart(2, '0')}`;
}
