// scripts/lib/registry-request.mjs
//
// The owner's own words, kept in a session's registry entry as `request` while the session is
// open, so that a session which takes over unfinished work need not guess what was asked.
// Secrets of a known shape are masked before the text is stored; others stay as written. Every save of the registry goes through
// writeRegistry, so that one place drops the text when the session ends, whichever command ended it.

import { readFileSync } from 'node:fs';
import { readBackup, writeFileAtomic } from './atomic-write.mjs';
import { redact } from './redact.mjs';
import { maskHard } from './secret-patterns.mjs';

export const REQUEST_LIMIT = 20000;
const ENDED = ['merged', 'closed'];
const SEPARATOR = /\n\n--- added \S+ ---\n\n/;

// The requests in a text, each between NULs, so a comparison finds whole requests only.
const parts = (text) => `\0${text.split(SEPARATOR).map((p) => p.trim()).join('\0')}\0`;

/** The masked text of a --request-file and the kinds of secret masked in it. */
export function readRequest(file) {
  const fail = (why) => new Error(`--request-file ${file} ${why}; nothing was claimed`);
  let bytes;
  try {
    bytes = readFileSync(file);
  } catch (e) {
    throw fail(`cannot be read: ${e.message}`);
  }
  let raw;
  try {
    raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw fail('is not UTF-8 text');
  }
  if (!raw.trim()) throw fail('is empty');
  const { text, counts } = redact(raw);
  const hard = maskHard(text);
  return { text: hard.text, masked: [...Object.keys(counts), ...hard.masked] };
}

/** Adds the request to what claimSlot returned. Pure, because mutateRegistry may call it again; `at` is the time in the separating line. */
export function withRequest(claim, request, at) {
  const { session, registry } = claim;
  if (!request) return claim;
  if (ENDED.includes(session.state)) throw new Error(`session "${session.session}" is ${session.state}; a new request is a new session`);
  const saved = session.request;
  // Only the last one counts as a repeat (a retried claim): "blue", "red", "blue" ends on blue.
  if (saved && parts(saved).endsWith(parts(request.text))) return { ...claim, repeated: true };
  const text = saved ? `${saved}\n\n--- added ${at} ---\n\n${request.text}` : request.text;
  if (text.length > REQUEST_LIMIT) {
    throw new Error(`the saved request of "${session.session}" would be ${text.length} characters, the limit is ${REQUEST_LIMIT} per session; nothing was saved. Name long material by its path instead of pasting it`);
  }
  const next = { ...session, request: text };
  return { ...claim, session: next, registry: { ...registry, sessions: registry.sessions.map((s) => (s.session === next.session ? next : s)) } };
}

/** The line a claim prints about the request, or null. */
export function requestNote({ session, created, repeated }, request) {
  const size = `${session.request?.length} of ${REQUEST_LIMIT} characters`;
  if (repeated) return `request not added: it is the last saved one (${size})`;
  if (request) return `request saved: ${size}${request.masked.length ? `; masked: ${request.masked.join(', ')}` : ''}`;
  return created ? `warning: the request is not saved; write the user's own words to a file and run: bun scripts/pr-registry.mjs claim --plan ${session.plan} --session ${session.session} --request-file <file>` : null;
}

export function withoutRequest(session) {
  const { request, ...rest } = session ?? {};
  return rest;
}

/** Writes the registry, without the requests of ended sessions. The backup holds the state before, so they leave that file too. */
export function writeRegistry(registryPath, registry) {
  const ended = new Set(registry.sessions.filter((s) => s.request !== undefined && ENDED.includes(s.state)).map((s) => s.session));
  const write = (file, data, opts) => {
    const sessions = data.sessions.map((s) => (ended.has(s.session) ? withoutRequest(s) : s));
    writeFileAtomic(file, `${JSON.stringify({ ...data, sessions }, null, 2)}\n`, opts);
  };
  write(registryPath, registry, { keepBackup: true });
  try {
    const backup = ended.size ? readBackup(registryPath) : null;
    if (backup) write(`${registryPath}.bak`, JSON.parse(backup));
  } catch (e) {
    console.error(`warning: the change is saved, but ${registryPath}.bak may still hold the request of an ended session: ${e.message}`);
  }
}
