export function sumByRate(lines) {
  const rows = new Map();
  for (const { taxRate, net, tax } of lines) {
    const row = rows.get(taxRate) ?? { rate: taxRate, net: 0, tax: 0 };
    rows.set(taxRate, { ...row, net: row.net + net, tax: row.tax + tax });
  }
  return [...rows.values()].sort((a, b) => b.rate - a.rate);
}

// An archived invoice has no taxes list, only the tax stored on each line.
export function taxesOf(invoice) {
  return invoice.taxes ?? sumByRate(invoice.lines);
}
