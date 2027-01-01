import { priceOrder } from './price.mjs';

const COLUMNS = ['id', 'day', 'customer', 'total'];

export function exportOrders(orders) {
  const rows = orders.map((order) => [order.id, order.day, order.customer, priceOrder(order).totalCents]);
  return [COLUMNS, ...rows, ''].map((row) => (row ? row.join(',') : '')).join('\n');
}
