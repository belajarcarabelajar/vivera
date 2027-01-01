import { priceOrder } from './price.mjs';

const COLUMNS = ['id', 'day', 'customer', 'total', 'discount', 'delivery'];

export function exportOrders(orders) {
  const rows = orders.map((order) => {
    const price = priceOrder(order);
    return [order.id, order.day, order.customer, price.totalCents, price.discountCents, price.deliveryCents];
  });
  return [COLUMNS, ...rows, ''].map((row) => (row ? row.join(',') : '')).join('\n');
}
