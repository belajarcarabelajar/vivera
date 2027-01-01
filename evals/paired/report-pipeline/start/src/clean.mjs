// Columns: date,id,shop,cents
export function clean(csv) {
  const seen = new Set();
  const rows = [];
  for (const line of csv.split('\n').slice(1)) {
    if (!line.trim()) continue;
    const [day, id, shop, cents] = line.split(',');
    if (seen.has(id)) continue;
    seen.add(id);
    rows.push({ day, shop, cents: Number(cents) });
  }
  return rows;
}
