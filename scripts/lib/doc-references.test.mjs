import { afterAll, test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { findDocReferences, checkDocReferences } from './doc-references.mjs';

const TICK = '`';
const FENCE = TICK.repeat(3);

function fixture(docText) {
  const root = mkdtempSync(path.join(tmpdir(), 'doc-references-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, 'scripts', 'lib'), { recursive: true });
  mkdirSync(path.join(root, 'skills', 'demo'), { recursive: true });
  writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({ scripts: { 'plan:check': 'bun scripts/plan.mjs', 'plan:run': 'x', test: 'bun test' } }),
  );
  writeFileSync(
    path.join(root, 'scripts', 'plan.mjs'),
    "import { parse } from './lib/args.mjs';\nconst dry = argv.includes('--dry-run');\n",
  );
  writeFileSync(path.join(root, 'scripts', 'lib', 'args.mjs'), "export const parse = (a) => a.includes('--json');\n");
  writeFileSync(path.join(root, 'skills', 'demo', 'SKILL.md'), docText);
  return { root, files: ['skills/demo/SKILL.md'] };
}

const run = (docText) => checkDocReferences(fixture(docText));

test('a missing script is a finding', () => {
  const { findings, checked } = run(`Run ${TICK}bun scripts/gone.mjs${TICK} first.\n`);
  expect(checked).toBe(1);
  expect(findings).toHaveLength(1);
  expect(findings[0]).toMatchObject({ file: 'skills/demo/SKILL.md', line: 1 });
  expect(findings[0].message).toContain('scripts/gone.mjs');
});

test('a flag present only in an imported lib passes', () => {
  const { findings, checked } = run(`${TICK}bun scripts/plan.mjs --json${TICK}\n`);
  expect(findings).toEqual([]);
  expect(checked).toBe(1);
});

test('an unknown flag is a finding naming the flag', () => {
  const { findings } = run(`x\n${TICK}bun scripts/plan.mjs --dry-run --bogus | head${TICK}\n`);
  expect(findings).toHaveLength(1);
  expect(findings[0].line).toBe(2);
  expect(findings[0].message).toContain('--bogus');
});

test('flags after a shell separator belong to the next command', () => {
  const refs = findDocReferences(`${TICK}bun scripts/plan.mjs --json && ls --all${TICK}`, 'a.md');
  expect(refs).toEqual([{ file: 'a.md', line: 1, kind: 'script', ref: 'scripts/plan.mjs', flags: ['--json'] }]);
});

test('a known npm prefix with a missing name is a finding', () => {
  const { findings, checked } = run(`Use ${TICK}bun run plan:sinc -- --x${TICK}.\n`);
  expect(checked).toBe(1);
  expect(findings).toHaveLength(1);
  expect(findings[0].message).toContain('plan:sinc');
});

test('a known npm name passes after stripping trailing args', () => {
  const { findings, checked } = run(`${TICK}bun run plan:check -- --plan x${TICK}\n`);
  expect(checked).toBe(1);
  expect(findings).toEqual([]);
});

test('an unprefixed generic name and an unknown prefix are skipped', () => {
  const { findings, checked } = run(`${TICK}bun run lint${TICK} and ${TICK}bun run check:terarah${TICK}\n`);
  expect(checked).toBe(0);
  expect(findings).toEqual([]);
});

test('a placeholder such as <plan.md> is skipped', () => {
  const { findings, checked } = run(`${TICK}bun scripts/<plan.md>${TICK} and ${TICK}skills/<name>/SKILL.md${TICK}\n`);
  expect(checked).toBe(0);
  expect(findings).toEqual([]);
});

test('a docs/code-plan path is skipped', () => {
  const { findings, checked } = run(`See ${TICK}docs/code-plan/2026-01-01-x/plan.md${TICK}.\n`);
  expect(checked).toBe(0);
  expect(findings).toEqual([]);
});

test('a json fence is skipped while a bash fence is read', () => {
  const doc = [
    `${FENCE}json`,
    '{"cmd": "bun scripts/gone.mjs"}',
    FENCE,
    `${FENCE}bash`,
    'bun scripts/also-gone.mjs',
    FENCE,
  ].join('\n');
  const { findings, checked } = run(doc);
  expect(checked).toBe(1);
  expect(findings).toHaveLength(1);
  expect(findings[0].line).toBe(5);
  expect(findings[0].message).toContain('scripts/also-gone.mjs');
});

test('a backticked missing path is a finding', () => {
  const { findings, checked } = run(`Read ${TICK}templates/nope.md${TICK} and ${TICK}skills/demo${TICK}.\n`);
  expect(checked).toBe(2);
  expect(findings).toHaveLength(1);
  expect(findings[0].message).toContain('templates/nope.md');
});

test('a fully valid line produces no findings', () => {
  const line = `Run ${TICK}bun scripts/plan.mjs --dry-run --json${TICK}, then ${TICK}bun run plan:run${TICK}, see ${TICK}skills/demo/SKILL.md${TICK}.\n`;
  const { findings, checked } = run(line);
  expect(findings).toEqual([]);
  expect(checked).toBe(3);
});

test('a flag counts only as a whole dashed token, so English words in the source do not pass', () => {
  const f = fixture(`${TICK}bun scripts/size.mjs --length --return --each${TICK}\n`);
  writeFileSync(path.join(f.root, 'scripts', 'size.mjs'), 'for (const each of list) { if (each.length) return each; }\n');
  const { findings } = checkDocReferences(f);
  expect(findings.map((x) => x.message)).toEqual([
    'scripts/size.mjs has no flag --length',
    'scripts/size.mjs has no flag --return',
    'scripts/size.mjs has no flag --each',
  ]);
});

test('a dashed flag in a prefix test, a template, or a regex passes, and a longer flag does not stand in for a shorter one', () => {
  const f = fixture(`${TICK}bun scripts/forms.mjs --tier x --out y --base z --all --dry${TICK}\n`);
  writeFileSync(
    path.join(f.root, 'scripts', 'forms.mjs'),
    "a.startsWith('--tier=');\nconst u = `--out=${o}`;\nif (/^--base$/.test(a)) {}\nconst s = '--all-files --dry-run';\n",
  );
  const { findings } = checkDocReferences(f);
  expect(findings.map((x) => x.message)).toEqual([
    'scripts/forms.mjs has no flag --all',
    'scripts/forms.mjs has no flag --dry',
  ]);
});

test('an unprefixed npm name is checked against package.json unless it is a generic other-project example', () => {
  const { findings, checked } = run(`${TICK}bun run metricz${TICK}, ${TICK}bun run test${TICK}, ${TICK}bun run lint${TICK}\n`);
  expect(checked).toBe(2);
  expect(findings.map((x) => x.message)).toEqual(['bun run metricz: no such script in package.json']);
});

test('a misspelled bun subcommand in a code span or a shell fence is a finding, while prose is not read', () => {
  const doc = [
    `Run ${TICK}bun rnu x${TICK}, ${TICK}bun tset scripts/${TICK} and ${TICK}bun test${TICK}.`,
    `${FENCE}bash`,
    'bun instal',
    FENCE,
    'In prose bun is fine.',
  ].join('\n');
  const { findings, checked } = run(doc);
  expect(checked).toBe(4);
  expect(findings.map((x) => [x.line, x.message])).toEqual([
    [1, 'bun rnu: not a bun subcommand'],
    [1, 'bun tset: not a bun subcommand'],
    [3, 'bun instal: not a bun subcommand'],
  ]);
});

test('a backticked root-level file name is checked, and a near miss of a root file is a finding', () => {
  const f = fixture(`${TICK}package.json${TICK}, ${TICK}install.sh${TICK}, ${TICK}instal.sh${TICK}, ${TICK}packge.json${TICK}, ${TICK}SKILL.md${TICK}\n`);
  writeFileSync(path.join(f.root, 'install.sh'), '');
  const { findings, checked } = checkDocReferences(f);
  expect(checked).toBe(4);
  expect(findings.map((x) => x.message)).toEqual([
    'path instal.sh does not exist at the repository root (did you mean install.sh?)',
    'path packge.json does not exist at the repository root (did you mean package.json?)',
  ]);
});
