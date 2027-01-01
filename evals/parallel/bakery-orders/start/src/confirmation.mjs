import { formatMoney } from './money.mjs';
import { priceOrder } from './price.mjs';

export function confirmation(order) {
  const { lines, totalCents } = priceOrder(order);
  return [
    `Order ${order.id} for ${order.customer}`,
    `Pick up on ${order.day}`,
    ...lines.map(({ label, count, cents }) => `${count} x ${label}: ${formatMoney(cents)}`),
    `Total: ${formatMoney(totalCents)}`,
    '',
  ].join('\n');
}
