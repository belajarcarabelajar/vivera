// Every record that is not a blank line, with the line of the file it starts on.
function splitRecords(text) {
  const records = [];
  let fields = [];
  let field = '';
  let quoted = false;
  let line = 1;
  let start = 1;
  const endRecord = () => {
    fields.push(field.trim());
    if (fields.length > 1 || fields[0] !== '') records.push({ line: start, fields });
    fields = [];
    field = '';
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '\n') line++;
    if (quoted) {
      if (char !== '"') field += char;
      else if (text[i + 1] === '"') field += text[i++];
      else quoted = false;
    } else if (char === '"' && field.trim() === '') quoted = true;
    else if (char === ',') {
      fields.push(field.trim());
      field = '';
    } else if (char === '\n') {
      endRecord();
      start = line;
    } else field += char;
  }
  endRecord();
  return records;
}

// One { line, row } per row, each row keyed by the column names in lower case.
export function parseNumberedRows(text) {
  const [header = { fields: [] }, ...records] = splitRecords(text);
  const keys = header.fields.map((key) => key.toLowerCase());
  return records.map(({ line, fields }) => ({ line, row: Object.fromEntries(fields.map((value, i) => [keys[i], value])) }));
}

export function parseCsv(text) {
  return parseNumberedRows(text).map(({ row }) => row);
}
