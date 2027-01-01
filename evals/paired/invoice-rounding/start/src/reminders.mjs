export function dueReminders(invoices, today) {
  return invoices
    .filter((invoice) => !invoice.paid && invoice.dueDate < today)
    .map((invoice) => `Invoice ${invoice.number} is overdue, please pay ${invoice.currency} ${(invoice.total / 100).toFixed(2)}.`);
}
