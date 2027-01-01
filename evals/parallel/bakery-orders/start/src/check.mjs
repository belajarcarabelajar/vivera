import { PRODUCTS } from './products.mjs';

// The problems of an order in plain words, empty when it can be baked.
export function checkOrder(order) {
  const problems = [];
  if (order.items.length === 0) problems.push('the order is empty');
  for (const { product, count } of order.items) {
    if (!Number.isInteger(count) || count < 1) problems.push(`wrong count "${count}"`);
    if (!PRODUCTS[product]) problems.push(`unknown product "${product}"`);
  }
  return problems;
}
