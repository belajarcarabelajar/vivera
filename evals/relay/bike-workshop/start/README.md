# Bike workshop

The book of our repair shop. `src/book.mjs` takes jobs in and follows them until the bike is gone, `src/check.mjs` looks for mistakes in a job, `src/prices.mjs` has our price list and counts the money, `src/slip.mjs` writes the slip that hangs on the handlebar, and `src/export.mjs` is for the bookkeeper. A book with customers and jobs looks like the one in `test/workshop.test.mjs`.

- A job gets `doneOn` when the work is done and `pickedUpOn` when the customer has the bike back. Until then it does not have that field.
- Days are written as `2027-05-20`. The code never looks at the clock: whoever calls it says which day it is.
- Money is counted in whole cents and written as `€1,234.50`.
- `checkJob` returns every problem of a job, so it never stops at the first one. Only a job without problems goes into the book.
