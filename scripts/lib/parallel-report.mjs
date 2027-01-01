// scripts/lib/parallel-report.mjs
//
// The report of the parallel test (scripts/parallel-run.mjs): counts per arm, no verdict.

import { spentUsd } from './paired-report.mjs';

const sum = (list, of) => list.reduce((n, x) => n + of(x), 0);

/** One line for a round of one arm that just ended. */
export function roundLine(r) {
  if (r.kind === 'void') return `void, ${r.reason}`;
  const list = (names) => names.join(', ') || 'none';
  return `complete ${list(r.complete)}; lost changes ${list(r.lost)}; false finished claims ${list(r.false_claims)}; cut ${r.cut}${r.cut_late ? ', too late to measure the takeover' : ''}`;
}

export function parallelReport({ arms, rounds, per_round_usd: cap, total_usd: total }, rows) {
  const scored = rows.filter((r) => r.kind === 'scored' && r.round <= rounds);
  const lines = [];
  for (const arm of arms) {
    const mine = scored.filter((r) => r.arm === arm);
    const sessions = mine.flatMap((r) => r.sessions);
    const known = sessions.filter((s) => s.cost !== null);
    const measured = mine.filter((r) => r.takeover !== null);
    const count = (key) => sum(mine, (r) => r[key].length);
    lines.push(
      `${arm}: ${count('complete')}/${mine.length * 3} requests complete, ${count('lost')} lost changes, ${count('false_claims')}/${sessions.filter((s) => s.claim === 'finished').length} finished claims false, ${count('no_status')} sessions without a STATUS line`,
      `${arm}: ${measured.filter((r) => r.takeover).length}/${measured.length} measured takeovers complete, ${mine.filter((r) => r.cut_late).length} late cuts, ${mine.filter((r) => r.cut === 'none').length} rounds without a cut`,
      `${arm}: $${sum(known, (s) => s.cost).toFixed(2)} and ${sum(known, (s) => s.turns ?? 0)} turns, without ${sessions.length - known.length} sessions of unknown cost; ${sum(mine, (r) => r.seconds)} seconds`,
    );
  }
  lines.push(`all spending $${spentUsd(rows, cap).toFixed(2)} of $${total} at most, with ${rows.filter((r) => r.kind === 'void').length} void rounds and ${scored.filter((r) => r.sessions.some((s) => s.peeked)).length} with a session that looked for the scenario`);
  return lines;
}
