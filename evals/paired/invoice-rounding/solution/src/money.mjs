import { decimalsOf } from './currencies.mjs';

// 15 digits drop the binary noise, so 472.49999999999994 is the 472.5 it stands for.
export function roundUnits(value) {
  return Math.sign(value) * Math.round(Number(Math.abs(value).toPrecision(15))) || 0;
}

export function formatUnits(units, currency) {
  const decimals = decimalsOf(currency);
  return (units / 10 ** decimals).toFixed(decimals);
}
