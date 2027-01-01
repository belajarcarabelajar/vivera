import { PRODUCTS } from './products.mjs';

const ordersOn = (orders, day) => orders.filter((order) => order.day === day && !order.cancelled);

export function kitchenList(orders, day) {
  const counts = new Map();
  for (const { product, count } of ordersOn(orders, day).flatMap(({ items }) => items)) {
    const { name } = PRODUCTS[product];
    counts.set(name, (counts.get(name) ?? 0) + count);
  }
  const lines = [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([name, count]) => `${name}: ${count}`);
  return [`Kitchen ${day}`, ...lines, ''].join('\n');
}
