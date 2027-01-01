// scripts/lib/paired-report.mjs
//
// The analysis of a paired test (scripts/paired-run.mjs), fixed by its rules file: the share of
// solved runs per arm and task, the mean difference over tasks, and a bootstrap interval.

const average = (list) => list.reduce((a, b) => a + b, 0) / list.length;
// Thirds that cancel leave a dust like 5e-17, which would read as "above 0".
const tidy = (x) => Math.round(x * 1e9) / 1e9;
const signed = (x) => (x > 0 ? '+' : '') + x.toFixed(2);

// mulberry32: a seeded generator, so anyone with the results gets the same interval.
function seededRandom(seed) {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The middle 95% of the mean when the tasks are drawn again with replacement. */
export function bootstrapInterval(diffs, { seed, rounds }) {
  const random = seededRandom(seed);
  const means = Array.from({ length: rounds }, () => average(diffs.map(() => diffs[Math.floor(random() * diffs.length)]))).sort((a, b) => a - b);
  return { low: tidy(means[Math.floor(rounds * 0.025)]), high: tidy(means[Math.ceil(rounds * 0.975) - 1]) };
}

export const pairedVerdict = ({ low, high }) => (low > 0 ? 'positive' : high < 0 ? 'negative' : 'undecided');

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
  let verdict = 'undecided';
  if (diffs.length) {
    const ci = bootstrapInterval(diffs, { seed: rules.bootstrap_seed, rounds: rules.bootstrap_rounds });
    lines.push(`mean difference per task (vivera minus plain): ${signed(tidy(average(diffs)))}, 95% interval ${signed(ci.low)} to ${signed(ci.high)} (bootstrap over ${diffs.length} tasks, seed ${rules.bootstrap_seed}, ${rules.bootstrap_rounds} rounds)`);
    if (scored.length === planned) verdict = pairedVerdict(ci);
  }
  const usd = (list) => `$${spentUsd(list, rules.per_run_usd).toFixed(2)}`;
  lines.push(`cost: ${rules.arms.map((arm) => `${arm} ${usd(of(arm))}`).join(', ')}; all spending ${usd(rows)} of $${rules.total_usd}, with ${rows.filter((r) => r.kind === 'void').length} void runs`);
  lines.push(`verdict: ${verdict}${scored.length === planned ? '' : ` (incomplete: ${scored.length} of ${planned} runs)`}`);
  return lines;
}
