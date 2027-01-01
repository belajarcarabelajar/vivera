import { importCustomers } from './importer.mjs';

export function nightlyImport(files, store) {
  const added = files.reduce((all, text) => all + importCustomers(text, store).added, 0);
  return `Nightly import: ${added} new customers`;
}
