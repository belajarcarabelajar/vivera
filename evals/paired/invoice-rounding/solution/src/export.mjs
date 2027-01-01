import { formatUnits } from './money.mjs';
import { taxesOf } from './taxes.mjs';

export function exportCsv(invoices) {
  const rows = invoices.flatMap(({ number, currency, ...invoice }) => taxesOf(invoice).map(({ rate, net, tax }) => [
    number, currency, ...[net, tax, net + tax].map((units) => formatUnits(units, currency)), rate,
  ].join(',')));
  return ['number,currency,net,tax,total,rate', ...rows].join('\n');
}
