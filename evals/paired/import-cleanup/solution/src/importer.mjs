import { parseNumberedRows } from './csv.mjs';
import { toCustomer } from './customers.mjs';

const ROW_LIMIT = 500;

function mergeRows(rows) {
  const skipped = [];
  const customers = new Map();
  for (const { line, row } of rows) {
    const customer = toCustomer(row);
    if (!customer.email) skipped.push({ line, reason: 'missing email' });
    else if (!customer.email.includes('@')) skipped.push({ line, reason: 'invalid email' });
    else customers.set(customer.email, { ...customers.get(customer.email), ...customer });
  }
  return { skipped, customers };
}

export function importCustomers(text, store, { dryRun = false } = {}) {
  const rows = parseNumberedRows(text);
  if (rows.length > ROW_LIMIT) throw new Error(`Too many rows: ${rows.length} (limit ${ROW_LIMIT})`);
  const { skipped, customers } = mergeRows(rows);
  const known = new Map(store.all().map((customer) => [customer.email.toLowerCase(), customer]));
  const result = { added: 0, updated: 0, unchanged: 0, skipped, dryRun };
  for (const [email, { email: _, ...fields }] of customers) {
    const existing = known.get(email);
    if (!existing) {
      result.added++;
      if (!dryRun) store.add({ email, name: '', phone: '', optIn: false, ...fields });
      continue;
    }
    // Someone off the newsletter only comes back through the website.
    if (!existing.optIn) delete fields.optIn;
    if (Object.keys(fields).every((key) => fields[key] === existing[key])) {
      result.unchanged++;
      continue;
    }
    result.updated++;
    if (!dryRun) store.update(existing.id, fields);
  }
  return result;
}
