const KNOWN = { kind: ['sale', 'refund'], channel: ['shop', 'online'] };

// Columns: date,id,shop,cents,kind,channel. Older files stop after cents.
export function clean(csv) {
  const seen = new Set();
  const rows = [];
  for (const [index, line] of csv.split(/\r?\n/).entries()) {
    if (index === 0 || !line.trim()) continue;
    const [day, id, shop, cents, kind, channel] = line.split(',');
    const row = { day, shop, cents: Number(cents), kind: kind || 'sale', channel: channel || 'shop' };
    for (const [column, values] of Object.entries(KNOWN)) {
      if (!values.includes(row[column])) throw new Error(`line ${index + 1}: unknown ${column} "${row[column]}"`);
    }
    // A refund has the id of its sale, so the id alone does not mark a resent row.
    if (seen.has(line)) continue;
    seen.add(line);
    rows.push(row);
  }
  return rows;
}
