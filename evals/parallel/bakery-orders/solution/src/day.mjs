import { itemName } from './products.mjs';

const ordersOn = (orders, day) => orders.filter((order) => order.day === day && !order.cancelled);

export function kitchenList(orders, day) {
  const counts = new Map();
  for (const item of ordersOn(orders, day).flatMap(({ items }) => items)) {
    const name = itemName(item);
    counts.set(name, (counts.get(name) ?? 0) + item.count);
  }
  const lines = [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([name, count]) => `${name}: ${count}`);
  return [`Kitchen ${day}`, ...lines, ''].join('\n');
}

export function deliveryRoute(orders, day) {
  const stops = ordersOn(orders, day).filter(({ delivery }) => delivery).sort((a, b) => a.delivery.address.localeCompare(b.delivery.address));
  return [`Route ${day}`, ...stops.map(({ customer, delivery }) => `${delivery.address}: ${customer}`), ''].join('\n');
}
