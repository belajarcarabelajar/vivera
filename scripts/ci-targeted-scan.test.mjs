// ci-targeted: scans scripts/
// scripts/ci-targeted-scan.test.mjs
//
// A test that reads the whole scripts/ tree says so with one comment line, and every
// change under scripts/ selects it. Without that, a new helper that broke
// scripts/lib/git.test.mjs passed the targeted gate and failed the hosted full run.

import { expect, test } from 'bun:test';
import path from 'node:path';
import { buildIndex, planChecks } from './ci-targeted.mjs';
import { scanTests } from './lib/ci-targeted-scan.mjs';

const ROOT = path.resolve(import.meta.dir, '..');
const MARK = '// ci-targeted: scans scripts/';
const SOURCES = {
  'scripts/core.mjs': 'export const core = 1;\n',
  'scripts/core.test.mjs': "import { core } from './core.mjs';\n",
  'scripts/orphan.mjs': 'export const lonely = true;\n',
  'scripts/lib/scan.test.mjs': `import fs from 'node:fs';\n${MARK}\nconst x = 1;\n`,
};
const plan = (p, sources = SOURCES) => planChecks([p], { sources });
const tests = (pl) => pl.suites.find((s) => s.name === 'tests')?.cmd.slice(4) ?? [];

test('an edited script selects a marked test in another directory', () => {
  const pl = plan('scripts/core.mjs');
  expect([pl.full, tests(pl)]).toEqual([false, ['./scripts/core.test.mjs', './scripts/lib/scan.test.mjs']]);
});

test('a deleted test or a data file under scripts/ selects a marked test', () => {
  for (const p of ['scripts/gone.test.mjs', 'scripts/data.json']) {
    const pl = plan(p);
    expect([p, pl.full]).toEqual([p, false]);
    expect(tests(pl)).toContain('./scripts/lib/scan.test.mjs');
  }
});

test('a change outside scripts/ does not select a marked test', () => {
  expect(tests(plan('docs/note.md'))).toEqual([]);
});

test('a marked test does not count as reaching a script, so an orphan still forces the full list', () => {
  const pl = plan('scripts/orphan.mjs');
  expect(pl.full).toBe(true);
  expect(pl.suites[0].reasons).toEqual(['scripts/orphan.mjs: no test reaches it']);
});

test('the comment inside a fixture string, or with other text on its line, marks nothing', () => {
  const sources = {
    ...SOURCES,
    'scripts/quoted.test.mjs': `const FIXTURE = '${MARK}';\n`,
    'scripts/longer.test.mjs': `${MARK} sometimes\n`,
    'scripts/helper.mjs': `${MARK}\n`,
  };
  expect(tests(plan('scripts/core.mjs', sources))).toEqual(['./scripts/core.test.mjs', './scripts/lib/scan.test.mjs']);
});

test('in this repository a changed helper selects every test that reads all of scripts/', () => {
  const changed = 'scripts/lib/registry-extra-test-helpers.mjs';
  const index = buildIndex(ROOT, [changed], 'HEAD');
  const pl = planChecks([changed], index);
  expect(pl.full).toBe(false);
  const missing = ['lib/git', 'install-timeout-contract', 'retired-code', 'memory-index', 'drop-context-hooks', 'legacy-skill-names']
    .map((n) => `./scripts/${n}.test.mjs`).filter((t) => !tests(pl).includes(t));
  expect(missing).toEqual([]);
  // This file names the changed path, so only its marker shows that other changes select it too.
  expect(scanTests([changed], index.sources)).toContain('scripts/ci-targeted-scan.test.mjs');
});
