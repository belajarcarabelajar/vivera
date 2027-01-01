// scripts/lib/registry-request-check.mjs
//
// The two sections a pull request body needs before `open` pushes anything. "Request
// check": every item of the request with its evidence and its result. "Open risks": none,
// or each risk with an owner or a next step, because a run that wrote "not verified" in
// passing still called the work done. The same rules as text in a skill were often never
// read (design 2026-12-24-verification-check).

import { splitRow } from './plan-traceability.mjs';
import { oneLine } from './registry-evidence.mjs';

const COLUMNS = ['item', 'evidence', 'result'];
const SECTION = /^ {0,3}#{2,3}\s+request check\s*#*\s*$/i;
const RISKS = /^ {0,3}#{2,3}\s+open risks\s*#*\s*$/i;
const HEADING = /^ {0,3}(#{1,6})\s/;
const NO_EVIDENCE = /^(?:[-\u2013\u2014]*|n\/a|todo|tbd|pending)$/i;
const NOBODY = /^(?:none|unknown)$/i;
const FOLLOW_UP = /^(?:owner|next(?: steps?)?)$/;
const FOLLOW_UP_LABEL = /(?<![a-z])(?:owner|next(?: steps?)?)[*_]*\s*:/i;
const LIST_ITEM = /^( *(?:[-*+]|\d{1,9}[.)]) +)\S/;
const DIVIDER = /^ {0,3}(?:(?:- *){3,}|(?:\* *){3,}|(?:_ *){3,})$/;
const EXAMPLE = [
  '| Item | Evidence | Result |',
  '|---|---|---|',
  '| `--limit 20` from the request | `bun test limit.test.mjs` exit 0 | done |',
];
const RISK_EXAMPLE = [
  '- The installer was not run on Windows. Owner: the release manager',
  '- Large files were not measured. Next step: time a 1 GB import before the release',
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

// The body lines under every heading that matches `section`; all other lines and the
// headings themselves are blank.
function sectionLines(body, section) {
  let level = 0; // of the matching heading above this line, 0 outside such a section
  return outsideFences(body).map((line) => {
    const heading = HEADING.exec(line)?.[1].length;
    if (!heading) return level ? line : '';
    if (section.test(line)) level = heading;
    else if (heading <= level) level = 0;
    return '';
  });
}

// { tables: [{ header, rows }], rest }, where `rest` is the lines outside every table.
function splitTables(lines) {
  const tables = [];
  const rest = [];
  for (let i = 0; i < lines.length; i++) {
    const header = splitRow(lines[i]).map((h) => h.toLowerCase());
    const delimiter = splitRow(lines[i + 1] ?? '');
    if (!lines[i].includes('|') || delimiter.length !== header.length || !delimiter.every((c) => /^:?-+:?$/.test(c))) {
      rest.push(lines[i]);
      continue;
    }
    const rows = [];
    for (i += 2; lines[i]?.trim(); i++) rows.push(splitRow(lines[i]));
    tables.push({ header, rows });
    rest.push('');
  }
  return { tables, rest };
}

function requestProblems(body) {
  const rows = splitTables(sectionLines(body, SECTION)).tables.flatMap((table) => {
    const at = COLUMNS.map((c) => table.header.indexOf(c));
    if (at[0] < 0 || at[0] >= at[1] || at[1] >= at[2]) return [];
    return table.rows.map((cells) => at.map((n) => cells[n] ?? ''));
  });
  if (!rows.length) return ['the body has no "## Request check" section with a table of item, evidence and result'];
  return rows.flatMap(([item, evidence, result], i) => {
    const missing = [NO_EVIDENCE.test(plain(evidence)) && 'evidence', !plain(result) && 'result'].filter(Boolean);
    return missing.length ? [`row "${item || i + 1}" has no ${missing.join(' and no ')}`] : [];
  });
}

// The text of each top-level list item, with its wrapped lines and nested items.
function listItems(lines) {
  const items = [];
  let column = Infinity; // where the text of the current item starts, Infinity outside a list
  let afterBlank = false;
  for (const raw of lines) {
    const line = raw.replace(/\t/g, '    ');
    const indent = line.search(/\S/);
    const marker = LIST_ITEM.exec(line)?.[1];
    if (marker && indent < column) {
      items.push(line.slice(marker.length));
      column = marker.length;
    } else if (afterBlank && indent >= 0 && indent < column) {
      column = Infinity; // a new paragraph ends the list
    } else if (indent >= 0 && column < Infinity) {
      items[items.length - 1] += ` ${line.slice(marker?.length ?? 0).trim()}`;
    }
    afterBlank = indent < 0;
  }
  return items;
}

function isFilled(followUp) {
  const text = plain(followUp).replace(/^[\s(]+|[\s,;)\u2013\u2014-]+$/g, '');
  return !NO_EVIDENCE.test(text) && !NOBODY.test(text);
}

function riskProblems(body) {
  const { tables, rest } = splitTables(sectionLines(body, RISKS).map((line) => (DIVIDER.test(line) ? '' : line)));
  if (!tables.length && /^(?:[-+] *)?(?:none(?: known)?|no open risks)$/i.test(plain(rest.join(' ').replace(/<!--.*?-->/g, '')))) return [];
  const risks = tables.flatMap(({ header, rows }) => rows.map((cells) => ({
    name: cells[Math.max(header.indexOf('risk'), 0)],
    followUps: cells.filter((_, i) => FOLLOW_UP.test(header[i] ?? '')),
  })));
  for (const item of listItems(rest)) {
    const [name, ...followUps] = item.split(FOLLOW_UP_LABEL);
    risks.push({ name: name.replace(/[\s*_.(]+$/, ''), followUps });
  }
  if (!risks.length) return ['the body has no "## Open risks" section with the word none, or a list or table of risks'];
  return risks.flatMap(({ name, followUps }, i) => (
    followUps.some(isFilled) ? [] : [`risk "${name || i + 1}" has no owner and no next step`]));
}

// {} for complete sections, { line } with the waiver for the review record, or { error }.
export function requestCheck(body, waiver) {
  if (oneLine(waiver)) return { line: `Request check waived: ${oneLine(waiver)}` };
  const request = requestProblems(body);
  const risks = riskProblems(body);
  if (!request.length && !risks.length) return {};
  return {
    error: [
      ...(request.length ? [
        `Request check: ${request.join('; ')}`,
        'List each name, value, path and limit the request states, with where it was found:',
        ...EXAMPLE,
      ] : []),
      ...(risks.length ? [
        `Open risks: ${risks.join('; ')}`,
        'Write none, or each risk and each unverified point with an owner or a next step:',
        ...RISK_EXAMPLE,
      ] : []),
      'If these sections do not apply: --no-request-check "<reason>" (covers both, written in the PR body).',
    ].join('\n'),
  };
}
