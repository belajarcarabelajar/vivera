// scripts/lib/ci-targeted-scan.mjs
//
// The tests that read the whole scripts/ tree, such as scripts/lib/git.test.mjs. No
// import or path shows that, so each one declares it with MARK on a line of its own.

const MARK = /^\/\/ ci-targeted: scans scripts\/$/m;

/** Marked tests, when a path under scripts/ changed. They reach no script in particular,
 * so the caller must not count them as coverage of the changed file. */
export function scanTests(paths, sources) {
  if (!paths.some((p) => p.startsWith('scripts/'))) return [];
  return Object.keys(sources).filter((f) => f.endsWith('.test.mjs') && MARK.test(sources[f])).sort();
}
