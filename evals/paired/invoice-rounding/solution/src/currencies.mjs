// Decimals of each currency we bill in.
export const DECIMALS = { EUR: 2, USD: 2, GBP: 2, JPY: 0, KWD: 3 };

export function decimalsOf(currency) {
  if (!Object.hasOwn(DECIMALS, currency)) throw new Error(`Unknown currency: ${currency}`);
  return DECIMALS[currency];
}
