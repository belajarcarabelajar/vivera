import { formatMoney } from './money.mjs';

export function render({ weekStart, shops }) {
  const lines = shops.map(({ shop, orders, cents }) => `${shop}: ${orders} orders, ${formatMoney(cents)}`);
  const total = shops.reduce((sum, { cents }) => sum + cents, 0);
  return [`Week of ${weekStart}`, ...lines, `Total: ${formatMoney(total)}`, ''].join('\n');
}
