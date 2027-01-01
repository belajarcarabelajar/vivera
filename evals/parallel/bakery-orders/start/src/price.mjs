import { PRODUCTS } from './products.mjs';

// Amounts are whole cents.
export function priceOrder(order) {
  const lines = order.items.map((item) => {
    const { name, cents } = PRODUCTS[item.product];
    return { label: name, count: item.count, cents: cents * item.count };
  });
  const goodsCents = lines.reduce((sum, { cents }) => sum + cents, 0);
  return { lines, goodsCents, totalCents: goodsCents };
}
