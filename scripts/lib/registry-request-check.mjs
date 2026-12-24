// scripts/lib/registry-request-check.mjs
//
// The "Request check" table a pull request body needs before `open` pushes anything:
// every item of the request with its evidence and its result. The same rule as text
// in a skill was often never read (design 2026-12-24-verification-check).

import { splitRow } from './plan-traceability.mjs';
import { oneLine } from './registry-evidence.mjs';

const COLUMNS = ['item', 'evidence', 'result'];
const SECTION = /^ {0,3}#{2,3}\s+request check\s*#*\s*$/i;
const HEADING = /^ {0,3}(#{1,6})\s/;
const NO_EVIDENCE = /^(?:[-\u2013\u2014]*|n\/a|todo|tbd|pending)$/i;
const EXAMPLE = [
  '| Item | Evidence | Result |',
  '|---|---|---|',
  '| `--limit 20` from the request | `bun test limit.test.mjs` exit 0 | done |',
];

const plain = (cell) => cell.replace(/[`*_.]/g, '').trim();

// The body lines, with fenced ones blank. A fence closes only on its own character and at
// least its own length, so a longer fence can show a shorter one.
function outsideFences(body) {
  let fence = null;
  return body.split(/\r?\n/).map((line) => {
    const mark = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (mark && mark[1].startsWith(fence) && !mark[2].trim()) fence = null;
      return '';
    }
    if (!mark || (mark[1][0] === '`' && mark[2].includes('`'))) return line;
    fence = mark[1];
    return '';
  });
}

// [item, evidence, result] of every data row under a Request check heading.
function requestRows(body) {
  const lines = outsideFences(body);
  const rows = [];
  let level = 0; // of the Request check heading above this line, 0 outside such a section
  for (let i = 0; i < lines.length; i++) {
    const heading = HEADING.exec(lines[i])?.[1].length;
    if (heading) {
      if (SECTION.test(lines[i])) level = heading;
      else if (heading <= level) level = 0;
      continue;
    }
    if (!level || !lines[i].includes('|')) continue;
    const header = splitRow(lines[i]).map((h) => h.toLowerCase());
    const delimiter = splitRow(lines[i + 1] ?? '');
    if (delimiter.length !== header.length || !delimiter.every((c) => /^:?-+:?$/.test(c))) continue;
    const at = COLUMNS.map((c) => header.indexOf(c));
    const wanted = at[0] >= 0 && at[0] < at[1] && at[1] < at[2];
    for (i += 2; lines[i]?.trim() && !HEADING.test(lines[i]); i++) {
      const cells = splitRow(lines[i]);
      if (wanted) rows.push(at.map((n) => cells[n] ?? ''));
    }
    i--; // the line that ended the table can be a heading
  }
  return rows;
}

// {} for a complete table, { line } with the waiver for the review record, or { error }.
export function requestCheck(body, waiver) {
  if (oneLine(waiver)) return { line: `Request check waived: ${oneLine(waiver)}` };
  const rows = requestRows(body);
  const problems = rows.length ? [] : ['the body has no "## Request check" section with a table of item, evidence and result'];
  rows.forEach(([item, evidence, result], i) => {
    const missing = [NO_EVIDENCE.test(plain(evidence)) && 'evidence', !plain(result) && 'result'].filter(Boolean);
    if (missing.length) problems.push(`row "${item || i + 1}" has no ${missing.join(' and no ')}`);
  });
  if (!problems.length) return {};
  return {
    error: [
      `Request check: ${problems.join('; ')}`,
      'List each name, value, path and limit the request states, with where it was found:',
      ...EXAMPLE,
      'If the table does not apply: --no-request-check "<reason>" (written in the PR body).',
    ].join('\n'),
  };
}
