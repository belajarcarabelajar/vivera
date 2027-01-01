import { formatUnits } from './money.mjs';

export function dueReminders(invoices, today) {
  return invoices
    .filter((invoice) => !invoice.paid && invoice.total > 0 && invoice.dueDate < today)
    .map((invoice) => `Invoice ${invoice.number} is overdue, please pay ${invoice.currency} ${formatUnits(invoice.total, invoice.currency)}.`);
}
