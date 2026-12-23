import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { listTranscripts } from './transcript-list.mjs';

const dirs = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function project() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'transcript-list-'));
  dirs.push(root);
  const proj = path.join(root, 'proj');
  const subs = path.join(proj, 'sess', 'subagents');
  const archive = path.join(root, 'archive');
  fs.mkdirSync(subs, { recursive: true });
  fs.mkdirSync(archive);
  return { proj, subs, archive };
}

test('a transcript that is a symlink to a readable file is listed like a real one', () => {
  const { proj, subs, archive } = project();
  fs.writeFileSync(path.join(archive, 'old.jsonl'), '{}\n');
  fs.writeFileSync(path.join(proj, 'real.jsonl'), '{}\n');
  fs.symlinkSync(path.join(archive, 'old.jsonl'), path.join(proj, 'old.jsonl'));
  fs.symlinkSync(path.join(archive, 'old.jsonl'), path.join(subs, 'agent-a.jsonl'));
  const r = listTranscripts(proj, -Infinity);
  expect(r.mains.sort()).toEqual([path.join(proj, 'old.jsonl'), path.join(proj, 'real.jsonl')]);
  expect(r.subs).toEqual([path.join(subs, 'agent-a.jsonl')]);
  expect(r.unreadable).toBe(0);
});

test('a missing target is counted as unreadable for a main and for a subagent transcript', () => {
  const { proj, subs, archive } = project();
  fs.symlinkSync(path.join(archive, 'gone.jsonl'), path.join(proj, 'gone.jsonl'));
  fs.symlinkSync(path.join(archive, 'gone.jsonl'), path.join(subs, 'agent-b.jsonl'));
  expect(listTranscripts(proj, -Infinity)).toEqual({ mains: [], subs: [], unreadable: 2 });
});

// Root reads any file, so the mode bits prove nothing there.
test.skipIf(process.getuid?.() === 0)('a file without read permission is counted as unreadable', () => {
  const { proj } = project();
  fs.writeFileSync(path.join(proj, 'locked.jsonl'), '{}\n', { mode: 0o000 });
  expect(listTranscripts(proj, -Infinity)).toEqual({ mains: [], subs: [], unreadable: 1 });
});

test('a directory behind a .jsonl name is no transcript', () => {
  const { proj, archive } = project();
  fs.symlinkSync(archive, path.join(proj, 'dir.jsonl'));
  expect(listTranscripts(proj, -Infinity)).toEqual({ mains: [], subs: [], unreadable: 0 });
});

test('files and dead links last touched before the window start are left out', () => {
  const { proj, archive } = project();
  const old = new Date('2026-01-01T00:00:00Z');
  fs.writeFileSync(path.join(archive, 'old.jsonl'), '{}\n');
  fs.utimesSync(path.join(archive, 'old.jsonl'), old, old);
  fs.symlinkSync(path.join(archive, 'old.jsonl'), path.join(proj, 'old.jsonl'));
  fs.symlinkSync(path.join(archive, 'gone.jsonl'), path.join(proj, 'gone.jsonl'));
  fs.lutimesSync(path.join(proj, 'gone.jsonl'), old, old);
  expect(listTranscripts(proj, Date.parse('2026-02-01T00:00:00Z'))).toEqual({ mains: [], subs: [], unreadable: 0 });
});
