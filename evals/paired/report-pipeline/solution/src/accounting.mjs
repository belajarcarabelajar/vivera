export function accountingCsv({ shops }) {
  const sold = shops.filter(({ orders }) => orders > 0);
  return ['shop,orders,cents', ...sold.map(({ shop, orders, cents }) => `${shop},${orders},${cents}`), ''].join('\n');
}
