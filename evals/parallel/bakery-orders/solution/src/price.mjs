import { PRODUCTS, itemName } from './products.mjs';

export const VOUCHERS = {
  SPRING10: { percent: 10, until: '2027-04-30' },
  WELCOME5: { cents: 500, until: '2027-12-31' },
};
export const voucherCode = ({ code }) => (code ?? '').trim().toUpperCase();
export const ZONES = { town: { cents: 350, freeFrom: 4000 }, region: { cents: 700, freeFrom: Infinity } };
const TEXT_CENTS = 200;

function discount(order, goodsCents) {
  const { percent = 0, cents = 0 } = VOUCHERS[voucherCode(order)] ?? {};
  return Math.min(goodsCents, cents + Math.floor((goodsCents * percent) / 100));
}

function deliveryPrice({ delivery }, goodsCents) {
  if (!delivery) return 0;
  const { cents, freeFrom } = ZONES[delivery.zone];
  return goodsCents >= freeFrom ? 0 : cents;
}

// Amounts are whole cents.
export function priceOrder(order) {
  const lines = order.items.map((item) => {
    const { cents } = PRODUCTS[item.product];
    return { label: itemName(item), count: item.count, cents: (cents + (item.text ? TEXT_CENTS : 0)) * item.count };
  });
  const goodsCents = lines.reduce((sum, { cents }) => sum + cents, 0);
  const discountCents = discount(order, goodsCents);
  const deliveryCents = deliveryPrice(order, goodsCents);
  return { lines, goodsCents, discountCents, deliveryCents, totalCents: goodsCents - discountCents + deliveryCents };
}
