export function accountingCsv({ shops }) {
  return ['shop,orders,cents', ...shops.map(({ shop, orders, cents }) => `${shop},${orders},${cents}`), ''].join('\n');
}
