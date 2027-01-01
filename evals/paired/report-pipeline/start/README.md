# Weekly shop report

Turns the export of our tills into the Monday report. Three stages run one after the other: clean, totals, render. `src/pipeline.mjs` ties them together.

- The tills run on Windows, so their lines end in CRLF.
- When its connection drops, a till sends the same row again. Only one of them counts.
- A row that pays a customer back carries the id of the sale it belongs to.
- We write money as `€1,234.50`, and below zero as `-€5.00`.
- The cache is kept on disk and survives a new release of this code. A stage is skipped when its version and its input are the same as before, so its version in `src/cache.mjs` goes up whenever the same input can give another result.
- The accountant's program reads `accountingExport` by column position: `shop,orders,cents`, one line for each shop that sold something that week, in order of shop name. The cents are what was sold, before anything else happens to it.
