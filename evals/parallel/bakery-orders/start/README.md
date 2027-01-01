# Bakery orders

Takes the orders from the form on our website. `src/check.mjs` looks for problems, `src/price.mjs` counts the money, `src/confirmation.mjs` writes the text we mail, `src/day.mjs` makes the lists we print each morning, and `src/export.mjs` is for the bookkeeper. An order looks like the ones in `test/orders.test.mjs`.

- The form sends an empty string for a text field that nobody filled in. That is the same as no field at all.
- The customer sees all problems of an order at once, so `checkOrder` never stops at the first one. Only an order without problems is priced and confirmed.
- Money is counted in whole cents and written as `€1,234.50`, and below zero as `-€5.00`.
- A cancelled order stays in the file with `cancelled: true`. It is on none of the morning lists.
- The bookkeeper's program reads `id,day,customer,total` by position. It finds any later column by its heading. Amounts in the export are cents.
