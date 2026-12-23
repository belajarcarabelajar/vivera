// scripts/lib/transcript-list.mjs
//
// Lists the main and subagent transcripts of one Claude Code project dir.
// Symlinks are followed, because an archived transcript is a link to the file
// on another disk. One that cannot be read (disk not mounted, no permission) is
// counted, never thrown on, so the report can say its figures are too low.

import fs from 'node:fs';
import path from 'node:path';

// 'ok', 'skip' (not a file, or last written before the window), or 'unreadable'.
function stateOf(file, sinceMs) {
  // A file last written before the window start cannot have its first line inside it.
  const stale = (st) => st.mtimeMs < sinceMs;
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || stale(st)) return 'skip';
    fs.accessSync(file, fs.constants.R_OK);
    return 'ok';
  } catch {
    // The link is made after the last write, so an old link still means an old transcript.
    const link = fs.lstatSync(file, { throwIfNoEntry: false });
    return !link || stale(link) ? 'skip' : 'unreadable';
  }
}

export function listTranscripts(dir, sinceMs) {
  const out = { mains: [], subs: [], unreadable: 0 };
  const add = (list, file) => {
    const state = stateOf(file, sinceMs);
    if (state === 'ok') list.push(file);
    if (state === 'unreadable') out.unreadable++;
  };
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      const sd = path.join(p, 'subagents');
      if (!fs.existsSync(sd)) continue;
      for (const f of fs.readdirSync(sd)) if (/^agent-.*\.jsonl$/.test(f)) add(out.subs, path.join(sd, f));
    } else if (ent.name.endsWith('.jsonl')) add(out.mains, p);
  }
  return out;
}
