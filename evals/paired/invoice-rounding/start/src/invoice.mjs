import { roundUnits } from './money.mjs';

export function buildInvoice({ number, currency, dueDate, lines }) {
  const priced = lines.map((line) => {
    const net = roundUnits(line.quantity * line.unitPrice);
    return { ...line, net, tax: roundUnits(net * line.taxRate / 100) };
  });
  const net = priced.reduce((all, line) => all + line.net, 0);
  const tax = priced.reduce((all, line) => all + line.tax, 0);
  return { number, currency, dueDate, lines: priced, net, tax, total: net + tax };
}
