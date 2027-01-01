import { taxesOf } from './taxes.mjs';

const negate = (value = 0) => 0 - value;

export function creditNote(invoice, number) {
  return {
    ...invoice,
    number,
    creditFor: invoice.number,
    lines: invoice.lines.map((line) => ({
      ...line, quantity: negate(line.quantity), discount: negate(line.discount), net: negate(line.net),
    })),
    discount: negate(invoice.discount),
    taxes: taxesOf(invoice).map(({ rate, net, tax }) => ({ rate, net: negate(net), tax: negate(tax) })),
    net: negate(invoice.net),
    tax: negate(invoice.tax),
    total: negate(invoice.total),
  };
}
