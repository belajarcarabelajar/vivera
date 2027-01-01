// scripts/lib/pr-cost-target.mjs
//
// Cost targets for session-metrics. They inform and never gate: an over-target
// value changes a report line, not the exit code.
//
// The numbers are chosen by judgment on 2027-01-02, not derived. The basis is the
// report for 2026-12-20 to 2027-01-02: 11.65 USD per merged pull request (subagents
// included), 39.3 subagents per main session, and a startup prefix of 51.6% of
// subagent context. 15 subagents borrows the in-flight cap of the delegation rules
// (skills/vivera-rules/references/05-delegation.md) as a cap for a whole session.

// Each target is a maximum, so a value equal to it is within.
const COST_TARGETS = {
  costUsdPerMergedPr: { label: 'USD per merged PR', target: 8 },
  subagentsPerMain: { label: 'subagents per main session', target: 15 },
  startupPrefixShare: { label: 'startup-prefix share of subagents', target: 0.4 },
};

// A null value was not measured, so its status is unknown, never within. The same holds for a cost
// that leaves calls without a price out: it is a lower bound, which can only prove "over".
export function costTargets(values, { costIsPartial = false } = {}) {
  return Object.fromEntries(Object.entries(COST_TARGETS).map(([key, { target }]) => {
    const value = values[key];
    const isLowerBound = costIsPartial && key === 'costUsdPerMergedPr';
    const status = value !== null && value > target ? 'over' : value === null || isLowerBound ? 'unknown' : 'within';
    return [key, { value, target, status }];
  }));
}

export function costTargetRows(targets) {
  return Object.entries(targets).map(([key, { value, target, status }]) => {
    // Rounded, because 11.65 - 8 is 3.6500000000000004 in floating point.
    const verdict = status === 'over' ? `over by ${Number((value - target).toFixed(4))}` : status;
    return [`target: ${COST_TARGETS[key].label}`, status === 'unknown' ? null : `${target}, ${verdict}`];
  });
}
