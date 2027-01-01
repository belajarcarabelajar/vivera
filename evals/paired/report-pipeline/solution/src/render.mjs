import { formatMoney } from './money.mjs';

const net = ({ cents, refundCents }) => cents - refundCents;
const amounts = (entry) => `sales ${formatMoney(entry.cents)}, refunds ${formatMoney(entry.refundCents)}, net ${formatMoney(net(entry))}`;

export function render({ weekStart, shops }, { refundLimit }) {
  const sum = (key) => shops.reduce((total, shop) => total + shop[key], 0);
  const lines = [...shops].sort((a, b) => net(b) - net(a) || a.shop.localeCompare(b.shop)).map((entry) => {
    const flag = entry.refundCents > entry.cents * refundLimit ? ' (check refunds)' : '';
    return `${entry.shop}: ${entry.orders} orders, ${amounts(entry)}${flag}`;
  });
  const total = { cents: sum('cents'), refundCents: sum('refundCents') };
  const share = total.cents ? Math.round((sum('onlineCents') / total.cents) * 100) : 0;
  return [`Week of ${weekStart}`, ...lines, `Total: ${amounts(total)}`, `Online share: ${share}%`, ''].join('\n');
}
