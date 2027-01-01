export function toCustomer(row) {
  return { email: row.email, name: row.name, phone: row.phone, optIn: row.newsletter === 'yes' };
}
