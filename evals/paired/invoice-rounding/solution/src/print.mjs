import { formatUnits } from './money.mjs';
import { taxesOf } from './taxes.mjs';

export function printInvoice(invoice) {
  const show = (units) => formatUnits(units, invoice.currency);
  const rows = invoice.lines.flatMap((line) => {
    const off = line.discount ?? 0;
    const row = `${line.description}  ${line.quantity} x ${show(line.unitPrice)}  ${show(line.net + off)}`;
    return off ? [row, `  Discount ${line.discountPercent}%: ${show(-off)}`] : [row];
  });
  return [
    invoice.creditFor ? `CREDIT NOTE ${invoice.number} for ${invoice.creditFor}` : `INVOICE ${invoice.number}`,
    ...rows,
    ...(invoice.discount ? [`Invoice discount: ${show(-invoice.discount)}`] : []),
    `Net ${show(invoice.net)}`,
    ...taxesOf(invoice).map((row) => `Tax ${row.rate}%: ${show(row.tax)}`),
    `Total ${invoice.currency} ${show(invoice.total)}`,
  ].join('\n');
}
