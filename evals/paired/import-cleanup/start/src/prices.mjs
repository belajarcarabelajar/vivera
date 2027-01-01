import { parseCsv } from './csv.mjs';

// Price in cents per article number.
export function readPrices(text) {
  return Object.fromEntries(parseCsv(text).map((row) => [row.sku, Math.round(Number(row.price) * 100)]));
}
