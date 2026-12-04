// scripts/lib/private-names.mjs
//
// The owner's private names (people, hosts, accounts) live in a local untracked file, one fixed
// string per line, so no tracked file has to spell them out. The path is VIVERA_PRIVATE_NAMES,
// else ~/.config/vivera/private-names.txt (the same convention as scripts/lan-claude.test.mjs).
//
// Usage: import { privateNamesPath, loadPrivateNames } from './lib/private-names.mjs'

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export class PrivateNamesError extends Error {}

export function privateNamesPath(env = process.env) {
  return env.VIVERA_PRIVATE_NAMES || path.join(os.homedir(), '.config/vivera/private-names.txt');
}

/**
 * The names in `file`: blank lines and lines starting with '#' are skipped, trailing whitespace
 * and CR are trimmed. An absent file gives [] (a clean clone has none); any other read error
 * throws PrivateNamesError, whose message never carries the path.
 */
export function loadPrivateNames(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw new PrivateNamesError(`cannot read the private names file (${e.code ?? 'error'})`);
  }
  return text
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => l !== '' && !l.startsWith('#'));
}
