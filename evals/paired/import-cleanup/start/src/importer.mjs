import { parseCsv } from './csv.mjs';
import { toCustomer } from './customers.mjs';

export function importCustomers(text, store) {
  const customers = parseCsv(text).map(toCustomer);
  for (const customer of customers) store.add(customer);
  return { added: customers.length };
}
