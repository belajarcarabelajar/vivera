// scripts/lib/js-consumers.mjs
//
// Which JavaScript files import one given file. Each import path is resolved from the folder of the
// file that holds it, so a longer name that ends the same way, or the same name in another folder,
// does not count.

import { readFileSync } from 'node:fs';
import path from 'node:path';

// A relative path after from, import, import( or require(.
const IMPORT = /(?:\bfrom\s*|\bimport\s*|\b(?:import|require)\s*\(\s*)(['"])(\.[^'"]+)\1/g;

/** The paths in `files` that import `relFile`; every path is relative to `root`. */
export function consumersOf(root, relFile, files) {
  const target = path.posix.normalize(relFile);
  return files.filter((other) => {
    if (other === target || !/\.[cm]?js$/.test(other)) return false;
    let src;
    try { src = readFileSync(path.join(root, other), 'utf8'); } catch { return false; }
    const dir = path.posix.dirname(other);
    return [...src.matchAll(IMPORT)].some((m) => path.posix.join(dir, m[2]) === target);
  });
}
