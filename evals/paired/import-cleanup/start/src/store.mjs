export function createCustomerStore(customers = []) {
  const rows = customers.map((customer) => ({ ...customer }));
  const mails = [];
  return {
    mails,
    all: () => rows,
    add(customer) {
      rows.push({ id: Math.max(0, ...rows.map((row) => row.id)) + 1, ...customer });
    },
    update(id, fields) {
      const row = rows.find((candidate) => candidate.id === id);
      Object.assign(row, fields);
      mails.push(`${row.email}: your details changed`);
    },
  };
}
