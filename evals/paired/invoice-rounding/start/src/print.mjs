import { formatUnits } from './money.mjs';

export function printInvoice(invoice) {
  const rows = invoice.lines.map((line) => `${line.description}  ${line.quantity} x ${formatUnits(line.unitPrice)}  ${formatUnits(line.net)}`);
  return [
    `INVOICE ${invoice.number}`,
    ...rows,
    `Net ${formatUnits(invoice.net)}`,
    `Tax ${formatUnits(invoice.tax)}`,
    `Total ${invoice.currency} ${formatUnits(invoice.total)}`,
  ].join('\n');
}
