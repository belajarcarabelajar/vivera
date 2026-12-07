// Every test file whose relative imports reach scripts/lib/install-sandbox.mjs must
// call setDefaultTimeout at its own top level. bun resets the default timeout per
// file and runs a cached module once per `bun test` run, so the call inside
// install-sandbox.mjs only covers the first such file of a run.
import { test } from 'bun:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dir, '..');
const SANDBOX = 'scripts/lib/install-sandbox.mjs';

function importClosure(entry) {
  const seen = new Set();
  const visit = (rel) => {
    if (seen.has(rel) || !fs.existsSync(path.join(ROOT, rel))) return;
    seen.add(rel);
    const source = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    for (const [, spec] of source.matchAll(/\bfrom\s+['"](\.{1,2}\/[^'"]+\.mjs)['"]/g)) {
      visit(path.posix.join(path.posix.dirname(rel), spec));
    }
  };
  visit(entry);
  return seen;
}

const SANDBOX_TEST_FILES = fs
  .readdirSync(path.join(ROOT, 'scripts'), { recursive: true })
  .map((rel) => path.posix.join('scripts', String(rel).split(path.sep).join('/')))
  .filter((rel) => rel.endsWith('.test.mjs') && !rel.includes('node_modules/'))
  .filter((rel) => importClosure(rel).has(SANDBOX))
  .sort();

test('install sandbox test files each set their own default timeout', () => {
  assert.ok(SANDBOX_TEST_FILES.length > 20, `only ${SANDBOX_TEST_FILES.length} files reach ${SANDBOX}`);
  // Anchored at line start, so a string inside a test body does not count.
  const missing = SANDBOX_TEST_FILES.filter(
    (rel) => !/^setDefaultTimeout\(/m.test(fs.readFileSync(path.join(ROOT, rel), 'utf8')),
  );
  assert.deepEqual(missing, [], `${missing.length} files lack a top-level setDefaultTimeout(...):\n${missing.join('\n')}`);
});
