import { formatMoney } from './money.mjs';
import { priceOrder, voucherCode } from './price.mjs';

export function confirmation(order) {
  const { lines, discountCents, deliveryCents, totalCents } = priceOrder(order);
  return [
    `Order ${order.id} for ${order.customer}`,
    `${order.delivery ? 'Delivered' : 'Pick up'} on ${order.day}`,
    ...lines.map(({ label, count, cents }) => `${count} x ${label}: ${formatMoney(cents)}`),
    ...(voucherCode(order) ? [`Voucher ${voucherCode(order)}: -${formatMoney(discountCents)}`] : []),
    ...(order.delivery ? [`Delivery to ${order.delivery.address}: ${deliveryCents ? formatMoney(deliveryCents) : 'free'}`] : []),
    `Total: ${formatMoney(totalCents)}`,
    '',
  ].join('\n');
}
