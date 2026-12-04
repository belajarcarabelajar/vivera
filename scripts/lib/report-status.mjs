// scripts/lib/report-status.mjs
//
// Classifies a subagent's final report for session-metrics as counts only: the
// status word and whether the contract report lines are present. The report
// text is read here and never returned.

export const STATUSES = ['done', 'needs-input', 'blocked', 'failed', 'other', 'missing'];
const KNOWN = new Set(STATUSES.slice(0, 4));
// A line start may carry spaces, a list marker, then backticks or bold markers.
const lineStart = (label, flags = 'm') => new RegExp(`^[ \\t]*(?:[-*+][ \\t]+|\\d+[.)][ \\t]+)?[\`*_]*${label}`, flags);
const LINES = { notRead: lineStart('not read:', 'mi'), impact: lineStart('IMPACT:'), leastSure: lineStart('LEAST SURE:') };
const LABELS = { notRead: 'Not read', impact: 'IMPACT', leastSure: 'LEAST SURE' };

export function classifyReport(text) {
  const body = typeof text === 'string' ? text.trim() : '';
  const lines = Object.fromEntries(Object.entries(LINES).map(([k, re]) => [k, re.test(body)]));
  if (!body) return { status: 'missing', lines };
  const word = (body.replace(/^[\s*_#>`~.:-]+/, '').match(/^[a-z][a-z_-]*/i)?.[0] ?? '')
    .toLowerCase().replace(/_/g, '-').replace(/-+$/, '');
  return { status: KNOWN.has(word) ? word : 'other', lines };
}

// subs carry agentType and lastText; nameOf folds an agentType into a printable name.
export function reportsByType(subs, nameOf) {
  const out = Object.create(null);
  for (const t of subs) {
    const name = nameOf(t.agentType ?? 'unknown');
    const row = out[name] ??= {
      runs: 0,
      status: Object.fromEntries(STATUSES.map((s) => [s, 0])),
      lines: Object.fromEntries(Object.keys(LINES).map((k) => [k, 0])),
    };
    const r = classifyReport(t.lastText);
    row.runs++;
    row.status[r.status]++;
    for (const k of Object.keys(LINES)) if (r.lines[k]) row.lines[k]++;
  }
  // Code point order on ties, so the order is the same under every locale.
  return Object.fromEntries(Object.entries(out).sort(([a, x], [b, y]) => y.runs - x.runs || (a < b ? -1 : a > b ? 1 : 0)));
}

export function renderReports(reports, width) {
  const rows = Object.entries(reports).map(([name, r]) => {
    const st = STATUSES.filter((s) => r.status[s]).map((s) => `${s} ${r.status[s]}`).join(', ');
    const ln = Object.keys(LABELS).map((k) => `${LABELS[k]} ${r.lines[k]}`).join(', ');
    return `  ${name.padEnd(width - 2)}  runs ${r.runs}: ${st}; ${ln}`;
  });
  return ['', 'subagent reports by agentType', ...(rows.length ? rows : ['  (none)'])];
}
