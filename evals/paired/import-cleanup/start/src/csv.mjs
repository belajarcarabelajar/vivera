// One object per row, keyed by the column names in lower case.
export function parseCsv(text) {
  const [header, ...lines] = text.trim().split('\n');
  const keys = header.split(',').map((key) => key.trim().toLowerCase());
  return lines.map((line) => Object.fromEntries(line.split(',').map((value, i) => [keys[i], value.trim()])));
}
