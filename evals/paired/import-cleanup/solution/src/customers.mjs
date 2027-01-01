const COLUMNS = {
  email: ['email', 'e-mail', 'email address'],
  name: ['name', 'full name'],
  phone: ['phone', 'telephone'],
  optIn: ['newsletter'],
};

function cleanPhone(text) {
  const digits = text.replace(/\D/g, '');
  if (text.startsWith('+')) return `+${digits}`;
  return digits.startsWith('00') ? `+${digits.slice(2)}` : digits;
}

const CLEAN = {
  email: (text) => text.toLowerCase(),
  name: (text) => text,
  phone: cleanPhone,
  optIn: (text) => text.toLowerCase() === 'yes',
};

// Only the fields the row fills in, so an empty one never replaces a known value.
export function toCustomer(row) {
  const filled = Object.entries(COLUMNS)
    .map(([field, names]) => [field, names.map((name) => row[name]).find(Boolean)])
    .filter(([, text]) => text);
  return Object.fromEntries(filled.map(([field, text]) => [field, CLEAN[field](text)]));
}
