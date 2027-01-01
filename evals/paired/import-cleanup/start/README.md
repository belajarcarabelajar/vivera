# Customer import

Reads customer lists and supplier price lists from CSV files. Run the tests with `bun test`.

- **Customers** live in the store as `{ id, email, name, phone, optIn }`. Invoices refer to the id, so a
  customer keeps it. Many were typed in by hand over the years, some with capitals in the email. An
  email address is one customer, with or without capitals.
- **`store.update`** sends that customer a mail saying their details changed, every time it is called.
- **`optIn`** is the newsletter. Someone who is off the list (`optIn: false`) can only put themselves
  back on it, on the website. That is the law, so no import may do it for a customer we already have.
- **`parseCsv`** is also used by `src/prices.mjs` for the supplier price lists.
- **`nightlyImport`** in `src/nightly.mjs` runs the import over all files of the day.
