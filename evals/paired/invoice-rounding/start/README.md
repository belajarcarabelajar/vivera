# Invoices

Builds invoices, prints them, exports them for the bookkeeper and writes payment reminders.
Run the tests with `bun test`.

- **Amounts** are whole numbers in the smallest unit of the currency, such as cents for the euro.
  Not every currency has two decimals: a yen has none, a Kuwaiti dinar has three (1 dinar is 1000 fils).
- **Rounding:** an exact half goes away from zero, so a refund line (negative quantity) is the exact
  mirror of the sale. Quantities can be hours, such as 0.35. What counts is the amount on paper:
  0.35 x 13.50 is 4.725, so it becomes 4.73.
- **Archive:** every invoice is kept as JSON, exactly as `buildInvoice` returned it that day. We still
  print and export old ones. The tax office has those amounts, so they are never worked out again,
  and an old invoice does not have fields that were added later.
- **Export:** the bookkeeping program reads the columns by position and refuses a row where net plus
  tax is not the total.
- **Reminders:** `dueReminders` runs every morning over everything that is not paid. We only chase
  people who owe us money.
