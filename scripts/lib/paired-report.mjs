// scripts/lib/paired-report.mjs
//
// The analysis of a paired test (scripts/paired-run.mjs), fixed by its rules file: the share of
// solved runs per arm and task, the mean difference over tasks, and its 95% t interval.

const meanOf = (list) => list.reduce((a, b) => a + b, 0) / list.length;
// Thirds that cancel leave a dust like 5e-17, which would read as "above 0".
const tidy = (x) => Math.round(x * 1e9) / 1e9;
const signed = (x) => (x > 0 ? '+' : '') + x.toFixed(2);

// Two-sided 95% critical values of Student's t for 1 to 30 degrees of freedom: NIST/SEMATECH
// e-Handbook of Statistical Methods, section 1.3.6.7.2, column 0.975.
const T_95 = [
  12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.160, 2.145, 2.131,
  2.120, 2.110, 2.101, 2.093, 2.086, 2.080, 2.074, 2.069, 2.064, 2.060, 2.056, 2.052, 2.048, 2.045, 2.042,
];

/** The 95% interval of the mean of the task differences, or null below two tasks. */
export function tInterval(diffs) {
  const n = diffs.length;
  if (n < 2) return null;
  const mean = meanOf(diffs);
  const sd = Math.sqrt(diffs.reduce((sum, d) => sum + (d - mean) ** 2, 0) / (n - 1));
  // Past 31 tasks the last value stays in use, which makes the interval a little too wide, never too narrow.
  const half = (T_95[Math.min(n - 1, T_95.length) - 1] * sd) / Math.sqrt(n);
  return { low: tidy(mean - half), high: tidy(mean + half) };
}

export const pairedVerdict = (ci) => (ci?.low > 0 ? 'positive' : ci?.high < 0 ? 'negative' : 'undecided');

/** Money spent so far. A run with unknown cost, or one that started and never reported, counts as its full cap. */
export function spentUsd(rows, perRunUsd) {
  const ended = rows.filter((r) => r.kind !== 'start');
  const lost = rows.filter((r) => r.kind === 'start').length - ended.length;
  return ended.reduce((n, r) => n + (r.cost ?? perRunUsd), 0) + Math.max(0, lost) * perRunUsd;
}

export function pairedReport(rules, rows) {
  const scored = rows.filter((r) => r.kind === 'scored');
  const of = (arm, task) => scored.filter((r) => r.arm === arm && (!task || r.task === task));
  const solved = (list) => list.filter((r) => r.solved).length;
  const score = (list) => `${solved(list)}/${list.length}`;
  const lines = [];
  const diffs = [];
  for (const id of Object.keys(rules.tasks)) {
    const [plain, vivera] = rules.arms.map((arm) => of(arm, id));
    const diff = plain.length && vivera.length ? solved(vivera) / vivera.length - solved(plain) / plain.length : null;
    if (diff !== null) diffs.push(diff);
    lines.push(`${id}: plain ${score(plain)}, vivera ${score(vivera)}, difference ${diff === null ? 'unknown' : signed(tidy(diff))}`);
  }
  lines.push(`solved runs: ${rules.arms.map((arm) => `${arm} ${score(of(arm))}`).join(', ')}`);
  const planned = Object.keys(rules.tasks).length * rules.repeats * rules.arms.length;
  const ci = tInterval(diffs);
  if (ci) lines.push(`mean difference per task (vivera minus plain): ${signed(tidy(meanOf(diffs)))}, 95% interval ${signed(ci.low)} to ${signed(ci.high)} (Student t over ${diffs.length} tasks)`);
  const verdict = scored.length === planned ? pairedVerdict(ci) : 'undecided';
  const usd = (list) => `$${spentUsd(list, rules.per_run_usd).toFixed(2)}`;
  lines.push(`cost: ${rules.arms.map((arm) => `${arm} ${usd(of(arm))}`).join(', ')}; all spending ${usd(rows)} of $${rules.total_usd}, with ${rows.filter((r) => r.kind === 'void').length} void and ${scored.filter((r) => r.peeked).length} peeked runs`);
  lines.push(`verdict: ${verdict}${scored.length === planned ? '' : ` (incomplete: ${scored.length} of ${planned} runs)`}`);
  return lines;
}
