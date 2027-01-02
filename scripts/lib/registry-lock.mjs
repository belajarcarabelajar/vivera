// scripts/lib/registry-lock.mjs
//
// One writer of a shared file at a time: the PR registry, plan.issues.json, and the plan files.
// The kernel holds the lock, through an SQLite write transaction on `<file>.lock`, and releases
// it when the process ends, also after a crash or SIGKILL. So no stale lock exists and nothing has
// to guess whether a holder is still alive: the file on disk means nothing by itself. It stays
// empty and stays there; removing it while someone holds it would let a second writer in.

import { accessSync, constants } from 'node:fs';
import { Database } from 'bun:sqlite';

// A save takes milliseconds, so only a stopped or hung holder makes a writer wait this long.
const WAIT_MS = 30000;

/** Runs the synchronous `fn` while no other process is inside withRegistryLock for this path. Not reentrant. */
export function withRegistryLock(registryPath, fn, { waitMs = WAIT_MS } = {}) {
  const file = `${registryPath}.lock`;
  let db;
  try {
    db = new Database(file);
    // SQLite opens a file this user may not write read-only, and then BEGIN locks nothing.
    accessSync(file, constants.W_OK);
    db.run(`PRAGMA busy_timeout = ${waitMs}`);
    // Without this, a transaction leaves a journal file beside the lock when its process is killed.
    db.run('PRAGMA journal_mode = MEMORY');
    db.run('BEGIN IMMEDIATE');
  } catch (e) {
    db?.close();
    const why = e.code === 'SQLITE_BUSY'
      ? `another process has held it for ${waitMs / 1000} s; nothing was written, run the command again`
      : `${e.message}; nothing was written, make it an empty file that you can write`;
    throw new Error(`cannot lock ${file}: ${why}`);
  }
  try {
    return fn();
  } finally {
    db.run('ROLLBACK');
    db.close();
  }
}
