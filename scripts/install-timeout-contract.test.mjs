// ci-targeted: scans scripts/
// Every test file whose relative imports reach scripts/lib/install-sandbox.mjs must
// call setDefaultTimeout at its own top level. bun resets the default timeout per
// file and runs a cached module once per `bun test` run, so the call inside
// install-sandbox.mjs only covers the first such file of a run.
import { test } from 'bun:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dir, '..');
const SANDBOX = 'scripts/lib/install-sandbox.mjs';

// Drops /* */ blocks and // line comments so an import named only in a comment does not
// count. Quoted strings are matched first and kept, so '//' inside 'https://x' survives.
// Strings are matched within one line only: a stray quote (say in a regex literal) then
// shields at most the rest of its own line, never a whole span of the file.
function stripComments(source) {
  return source.replace(
    /(['"`])(?:\\.|(?!\1)[^\\\n])*\1|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,
    (m) => (m.startsWith('/') ? '' : m),
  );
}

function importClosure(entry, root = ROOT) {
  const seen = new Set();
  const visit = (rel) => {
    if (seen.has(rel) || !fs.existsSync(path.join(root, rel))) return;
    seen.add(rel);
    const source = stripComments(fs.readFileSync(path.join(root, rel), 'utf8'));
    for (const [, spec] of source.matchAll(/(?:\bfrom\s+|\bimport\s*\(?\s*)['"](\.{1,2}\/[^'"]+\.mjs)['"]/g)) {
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

test('the import closure follows bare and dynamic relative imports', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'import-closure-'));
  try {
    const put = (rel, body) => {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), body);
    };
    // Specifiers are built from SANDBOX so this file's own source holds no literal import of it.
    const lib = path.posix.relative('scripts', SANDBOX);
    put(SANDBOX, '');
    put('scripts/bare.test.mjs', `import './${lib}';\n`);
    put('scripts/sub/dynamic.test.mjs', `const sb = await import("../${lib}");\n`);
    put('scripts/via-from.test.mjs', `import { sandbox } from './${lib}';\n`);
    put('scripts/unrelated.test.mjs', "await import('node:fs');\n");
    const reaches = Object.fromEntries(
      ['scripts/bare.test.mjs', 'scripts/sub/dynamic.test.mjs', 'scripts/via-from.test.mjs', 'scripts/unrelated.test.mjs'].map(
        (rel) => [rel, importClosure(rel, root).has(SANDBOX)],
      ),
    );
    assert.deepEqual(reaches, {
      'scripts/bare.test.mjs': true,
      'scripts/sub/dynamic.test.mjs': true,
      'scripts/via-from.test.mjs': true,
      'scripts/unrelated.test.mjs': false,
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the import closure skips imports named only inside a comment', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'import-closure-'));
  try {
    const put = (rel, body) => {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), body);
    };
    const lib = path.posix.relative('scripts', SANDBOX);
    put(SANDBOX, '');
    put('scripts/line-comment.test.mjs', `// see: import { sandbox } from './${lib}';\nconst url = 'https://example.com';\n`);
    put('scripts/block-comment.test.mjs', `/*\n * Example:\n *   await import('./${lib}');\n */\nexport {};\n`);
    put('scripts/url-string.test.mjs', `const u = 'http://x';\nimport './${lib}';\n`);
    const reaches = Object.fromEntries(
      ['scripts/line-comment.test.mjs', 'scripts/block-comment.test.mjs', 'scripts/url-string.test.mjs'].map(
        (rel) => [rel, importClosure(rel, root).has(SANDBOX)],
      ),
    );
    assert.deepEqual(reaches, {
      'scripts/line-comment.test.mjs': false,
      'scripts/block-comment.test.mjs': false,
      'scripts/url-string.test.mjs': true,
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
