const DAY = 86_400_000;

export function totals(rows, weekStart) {
  const shops = new Map();
  for (const { day, shop, cents, kind, channel } of rows) {
    const age = (Date.parse(day) - Date.parse(weekStart)) / DAY;
    if (age < 0 || age >= 7) continue;
    const entry = shops.get(shop) ?? { shop, orders: 0, cents: 0, onlineCents: 0, refundCents: 0 };
    if (kind === 'refund') {
      entry.refundCents += cents;
    } else {
      entry.orders += 1;
      entry.cents += cents;
      if (channel === 'online') entry.onlineCents += cents;
    }
    shops.set(shop, entry);
  }
  return { weekStart, shops: [...shops.values()].sort((a, b) => a.shop.localeCompare(b.shop)) };
}
