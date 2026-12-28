import { describe, test, expect } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

// Contract: a harvested rule is read by every later session, so each one names where
// its content came from, and content from outside text is never saved without the owner.

const ROOT = path.join(import.meta.dir, '..');
const LEDGER = 'templates/session-learning-ledger-template.md';
const REF = 'skills/vivera-sweep/references/01-learning-harvest.md';
const SWEEP = 'skills/vivera-sweep/SKILL.md';
const KINDS = ['session', 'owner', 'external'];

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/** The body of a Markdown section, up to the next heading of the same or a higher level. */
function section(text, headingStart) {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l.startsWith(headingStart));
  if (start < 0) throw new Error('missing heading: ' + headingStart);
  const level = lines[start].match(/^#+/)[0].length;
  const end = lines.findIndex((l, i) => i > start && /^#+ /.test(l) && l.match(/^#+/)[0].length <= level);
  return lines.slice(start, end < 0 ? undefined : end).join('\n');
}

/** The first table of a section, as one object per row keyed by column name. */
function table(text) {
  const rows = text.split('\n').filter((l) => l.startsWith('|'))
    .map((l) => l.replace(/^\||\|\s*$/g, '').split('|').map((c) => c.trim()));
  const [head, , ...body] = rows;
  return body.map((cells) => Object.fromEntries(head.map((name, i) => [name, cells[i] ?? ''])));
}

const plain = (cell) => cell.replaceAll('`', '');
const source = () => section(read(REF), '#### Where a rule came from');
/** The one list item of the source section that matches, without its nested items. */
function item(pattern) {
  const found = source().split(/\n(?=\s*- )/).filter((l) => /^\s*- /.test(l) && pattern.test(l));
  expect({ pattern: String(pattern), items: found.length }).toEqual({ pattern: String(pattern), items: 1 });
  return found[0];
}

describe('ledger', () => {
  const rules = () => table(section(read(LEDGER), '## 3. Distilled Rules'));

  test('the example rule names a source kind and the evidence behind it', () => {
    const [kind, ...evidence] = plain(rules()[0].Source ?? '').split(':');
    expect(KINDS).toContain(kind);
    expect(evidence.join(':').trim()).not.toBe('');
  });

  test('every row has as many cells as the header, so no value sits in the wrong column', () => {
    const counts = section(read(LEDGER), '## 3. Distilled Rules').split('\n')
      .filter((l) => l.startsWith('|')).map((l) => l.split('|').length);
    expect(new Set(counts).size).toBe(1);
  });

  test('an external rule needs approval before the in-repo write', () => {
    const rows = table(section(read(LEDGER), '## 4. Promotion Decision'));
    const inRepo = rows.filter((r) => r.Destination.includes('MEMORY.md'));
    const external = inRepo.filter((r) => r['Rule #'].includes('external'));
    expect(external).toHaveLength(1);
    expect(external[0].Approval).toContain('PENDING');
    const automatic = inRepo.filter((r) => r.Approval === 'not required');
    expect(automatic).toHaveLength(1);
    expect(automatic[0]['Rule #']).toContain('session');
  });

  test('the diagram decides on the source before anything is written', () => {
    const diagram = read(LEDGER).split('```mermaid')[1].split('```')[0];
    expect(diagram.match(/accDescr:.*/)[0]).toContain('source');
    const into = (node) => diagram.split('\n').filter((l) => new RegExp('--> ' + node + '\\b|\\| ' + node + '\\b').test(l));
    expect(into('InRepo').some((l) => l.trim().startsWith('Gate '))).toBe(false);
    expect(into('InRepo').some((l) => l.trim().startsWith('Source '))).toBe(true);
    expect(into('Parked')).toHaveLength(1);
  });

  test('the carry-forward checklist covers rules that wait for the owner', () => {
    const boxes = section(read(LEDGER), '## 5. Carry-Forward Pointer').split('\n').filter((l) => l.startsWith('- [ ]'));
    expect(boxes.some((l) => l.includes('external') && l.includes('Waiting on a human'))).toBe(true);
  });
});

describe('reference', () => {
  test('defines each source kind and what it names', () => {
    const rows = table(source());
    expect(rows.map((r) => plain(r.Source))).toEqual(KINDS);
    for (const row of rows) for (const cell of Object.values(row)) expect(cell).not.toBe('');
    expect(rows[0].Name).toContain('file:line');
    expect(rows[2].Name).toContain('URL');
    expect(rows[2]['Use it when']).toContain('pasted text');
  });

  test('a rule with no source is not kept', () => {
    expect(source()).toMatch(/empty Source[^.]*not kept/);
  });

  test('a mixed rule is judged with the external text removed', () => {
    expect(item(/^- Mixed/)).toMatch(/removed.*session.*external/s);
  });

  test('with the owner present, an external rule is asked and the safe option writes nothing', () => {
    const asked = item(/^\s+- Owner present/);
    expect(asked).toContain('Confirmation Protocol');
    expect(asked).toContain('header `Save rule`');
    expect(asked.match(/first option `([^`]+)`/)?.[1]).toBe('Keep in the ledger only');
  });

  test('an unattended run parks an external rule and writes nothing', () => {
    const parked = item(/^\s+- Unattended run/);
    for (const term of ['Waiting on a human', 'rule text', 'source', 'recommended answer', 'nothing is written', 'MEMORY.md', 'docs/memory/']) {
      expect({ term, found: parked.includes(term) }).toEqual({ term, found: true });
    }
  });

  test('an external rule raises no follow-up before the answer', () => {
    expect(item(/^- An `external` rule/)).toMatch(/no 6\.3 follow-up/);
  });

  test('the saved row names its source, and the benefit is stated as unmeasured', () => {
    expect(item(/^- The saved row/)).toContain('last column');
    expect(source()).toContain('not measured yet');
  });
});

describe('callers', () => {
  test('the sweep limits the automatic write by source and points to the reference', () => {
    const harvest = section(read(SWEEP), '### 6.2.8');
    const line = harvest.split('\n').find((l) => l.includes('in-repo automatically'));
    for (const kind of KINDS) expect(line).toContain('`' + kind + '`');
    expect(line).toContain('references/01-learning-harvest.md#where-a-rule-came-from');
  });

  test('no caller still says that every kept rule is written automatically', () => {
    for (const rel of [LEDGER, SWEEP, 'docs/guide/reference-companion-templates.md']) {
      const claims = read(rel).split('\n').filter((l) => /in-repo automatically/.test(l));
      for (const line of claims) expect({ rel, names: /external|outside/.test(line) }).toEqual({ rel, names: true });
    }
  });
});
