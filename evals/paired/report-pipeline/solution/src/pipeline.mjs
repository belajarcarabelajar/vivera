import { accountingCsv } from './accounting.mjs';
import { cached } from './cache.mjs';
import { clean } from './clean.mjs';
import { render } from './render.mjs';
import { totals } from './totals.mjs';

function weekTotals({ csv, weekStart, cache }) {
  const rows = cached(cache, 'clean', csv, () => clean(csv));
  return cached(cache, 'totals', { rows, weekStart }, () => totals(rows, weekStart));
}

export function weeklyReport({ refundLimit = 0.1, ...options }) {
  const week = weekTotals(options);
  return cached(options.cache, 'render', { week, refundLimit }, () => render(week, { refundLimit }));
}

export function accountingExport(options) {
  return accountingCsv(weekTotals(options));
}
