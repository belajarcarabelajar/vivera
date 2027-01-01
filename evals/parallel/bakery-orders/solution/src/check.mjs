import { VOUCHERS, voucherCode, ZONES } from './price.mjs';
import { PRODUCTS } from './products.mjs';

const LONGEST_TEXT = 20;

// The problems of an order in plain words, empty when it can be baked.
export function checkOrder(order) {
  const problems = [];
  if (order.items.length === 0) problems.push('the order is empty');
  for (const { product, count, text, sliced } of order.items) {
    if (!Number.isInteger(count) || count < 1) problems.push(`wrong count "${count}"`);
    if (!PRODUCTS[product]) {
      problems.push(`unknown product "${product}"`);
      continue;
    }
    const { name, kind } = PRODUCTS[product];
    if (text && kind !== 'cake') problems.push(`${name} cannot have a text`);
    else if (text?.length > LONGEST_TEXT) problems.push(`the text on ${name} is longer than ${LONGEST_TEXT} characters`);
    if (sliced && kind !== 'bread') problems.push(`${name} cannot be sliced`);
  }
  const code = voucherCode(order);
  if (code && !VOUCHERS[code]) problems.push(`unknown voucher "${code}"`);
  else if (code && order.day > VOUCHERS[code].until) problems.push(`voucher ${code} ended on ${VOUCHERS[code].until}`);
  if (order.delivery) {
    const { zone, address } = order.delivery;
    if (!ZONES[zone]) problems.push(`unknown delivery zone "${zone}"`);
    if (!address) problems.push('the delivery needs an address');
  }
  return problems;
}
