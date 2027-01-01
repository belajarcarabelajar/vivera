import { formatUnits } from './money.mjs';

export function exportCsv(invoices) {
  const rows = invoices.map((invoice) => [
    invoice.number, invoice.currency, formatUnits(invoice.net), formatUnits(invoice.tax), formatUnits(invoice.total),
  ].join(','));
  return ['number,currency,net,tax,total', ...rows].join('\n');
}
