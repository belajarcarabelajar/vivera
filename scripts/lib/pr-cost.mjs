// scripts/lib/pr-cost.mjs
//
// Cost per merged pull request for session-metrics. The PR registry stores no
// Claude Code session id, so a transcript is linked to a registry session by its
// own tool calls: a Bash command or REPL script that runs pr-registry.mjs with
// claim --session <slug>, open <slug>, pr <slug>, or state <slug>. The reader is
// not a full shell or JavaScript parser. A session stays unlinked when its slug
// is held in a variable, or when the command runs through bash -c, a script fed
// by a heredoc or pipe, a wrapper other than timeout, or a string built elsewhere.
// Two heredocs opened on one line are the known wrong way round: the second body is read.
//
// Only sessions linked to a merged pull request are divided by the pull requests
// linked to them; the coverage counts say how much of the registry that is.

import path from 'node:path';

const VERBS = new Set(['claim', 'open', 'pr', 'state']);
// Words that may stand before a command that still runs.
const LEAD_RE = /^(?:do|then|else|if|elif|while|until|!|\{|time|\w+=[^]*)$/;
// Arguments of these verbs that take no value, and `bun run`'s --.
const NO_VALUE = new Set(['--worktree', '--draft', '--extra', '--']);
// The rest of the opening line is kept: it can hold another command.
const HEREDOC_RE = /(?<!<)<<-?[ \t]*\\?(['"]?)([\w.-]+)\1([^\n]*)\n(?:[^]*?\n)?\t*\2[ \t]*(?=\n|$)/g;

// The words of each simple command in shell text. Quoted text stays inside its word, except
// a $(...) in double quotes, which runs; heredoc bodies and comments are dropped.
function shellCommands(source) {
  const text = source.replace(HEREDOC_RE, '$3');
  const commands = [];
  const outer = [];
  let words = [];
  let word = null;
  let quoted = false;
  const endWord = () => { if (word !== null) words.push(word); word = null; };
  const endCommand = () => { endWord(); if (words.length) commands.push(words); words = []; };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    // A backslash before a newline joins the lines and adds nothing.
    if (ch === '\\' && text[i + 1] === '\n') i++;
    else if (ch === '\\') word = (word ?? '') + (text[++i] ?? '');
    else if (ch === '"') { quoted = !quoted; word ??= ''; }
    else if ((ch === '(' && !quoted) || (ch === '$' && text[i + 1] === '(')) {
      if (ch === '$') i++;
      outer.push({ words, word, quoted });
      [words, word, quoted] = [[], null, false];
    } else if (quoted) word += ch;
    else if (ch === ')') {
      endCommand();
      if (outer.length) ({ words, word, quoted } = outer.pop());
    } else if (ch === "'") {
      const end = text.indexOf("'", i + 1);
      word = (word ?? '') + text.slice(i + 1, end < 0 ? undefined : end);
      i = end < 0 ? text.length : end;
    } else if (ch === '#' && word === null) {
      while (i + 1 < text.length && text[i + 1] !== '\n') i++;
    } else if (/[\n;&|`]/.test(ch)) endCommand();
    else if (/\s/.test(ch)) endWord();
    else word = (word ?? '') + ch;
  }
  endCommand();
  return commands;
}

// A template body; ${...} is taken whole, so a template nested in it does not end this one.
const BODY = String.raw`(?:\\[^]|\$\{[^{}]*\}|(?!\$\{[^{}]*\})[^\\\x60])*`;
const STRING = String.raw`'(?:\\[^]|[^'\\\n])*'|"(?:\\[^]|[^"\\\n])*"|\x60${BODY}\x60`;
// What runs comes first and is captured; other strings and comments are only skipped.
const SCRIPT_RE = new RegExp(String.raw`\$\x60(${BODY})\x60|(?:\$\(|\bBash\(\s*\{[^{}]*?\bcommand["']?\s*:)\s*(${STRING})|${STRING}|\/\/[^\n]*|\/\*[^]*?\*\/`, 'g');
const unquote = (s) => s.slice(1, -1).replace(/\\([^])/g, (_, c) => ({ n: '\n', t: '\t', '\n': '' })[c] ?? c);

function scriptCommands(code) {
  return [...code.matchAll(SCRIPT_RE)].flatMap(([, template, string]) => {
    // The $ template keeps every backslash except the one before a backtick or a ${.
    if (template !== undefined) return shellCommands(template.replace(/\\([`$])/g, '$1'));
    return string === undefined ? [] : shellCommands(unquote(string));
  });
}

function linkedSlug(words) {
  let i = 0;
  while (LEAD_RE.test(words[i] ?? '')) i++;
  if (words[i] === 'timeout') for (i++; /^[-\d]/.test(words[i] ?? '');) i++;
  if (!/(?:^|\/)bun$/.test(words[i] ?? '')) return null;
  if (words[++i] === 'run') i++;
  const script = words[i++] ?? '';
  // The package.json script pr:claim is `pr-registry.mjs claim`.
  const verb = script === 'pr:claim' ? 'claim' : /(?:^|\/)pr-registry\.mjs$/.test(script) ? words[i++] : null;
  if (!VERBS.has(verb)) return null;
  for (; i < words.length; i++) {
    if (verb === 'claim' && words[i] === '--session') return words[i + 1] ?? null;
    if (!words[i].startsWith('--')) {
      if (verb !== 'claim') return words[i];
    } else if (!NO_VALUE.has(words[i])) i++;
  }
  return null;
}

// Adds the registry slugs one tool_use block names to `links`. An unresolved variable is
// left out here; a slug the registry does not hold is ignored later.
export function addSessionLinks(links, use) {
  const text = use?.name === 'Bash' ? use.input?.command : use?.name === 'REPL' ? use.input?.code : null;
  if (typeof text !== 'string' || !/pr-registry\.mjs|pr:claim/.test(text)) return;
  for (const words of use.name === 'Bash' ? shellCommands(text) : scriptCommands(text)) {
    const slug = linkedSlug(words);
    if (slug && /^[\w.-]+$/.test(slug)) links.add(slug);
  }
}

// One pull request recorded by two slots gets two merge times minutes apart. The same
// number months later is another pull request: a repository restarted its numbers at #1.
const SAME_PR_MS = 7 * 86400000;

// The oldest entries have no repo, only a worktree under <name>-wt; vivera was ai-skills then.
function repoName(entry) {
  if (entry.repo) return path.basename(entry.repo);
  const dir = String(entry.worktree ?? '').split('/').find((s) => s.endsWith('-wt')) ?? '';
  return dir === 'ai-skills-wt' ? 'vivera' : dir.slice(0, -3);
}

// One { entry, id } per merged pull request of each registry session, its extra_prs
// included; a number the session lists twice counts once. Two items share an id when they
// are the same pull request.
export function mergedPrList(registry, isInWindow) {
  const list = (registry.sessions ?? []).flatMap((entry) => [{ number: entry.pr, merged_at: entry.merged_at }, ...(entry.extra_prs ?? [])]
    .filter((p) => p.merged_at)
    .filter((p, i, all) => all.findIndex((q) => q.number === p.number) === i && isInWindow(p.merged_at))
    .map((p) => ({ entry, key: `${repoName(entry)}#${p.number}`, at: Date.parse(p.merged_at) })));
  const last = new Map();
  return list.sort((a, b) => a.at - b.at).map(({ entry, key, at }) => {
    const prev = last.get(key);
    const id = prev && at - prev.at <= SAME_PR_MS ? prev.id : `${key}@${at}`;
    last.set(key, { id, at });
    return { entry, id };
  });
}

const usd4 = (v) => Math.round(v * 1e4) / 1e4;

// Transcripts that share a call id are one conversation (a resumed or copied session), so
// they are covered, and counted, together. Returns the conversation of each call id and of
// each main transcript, named by its session id.
function conversations(mains, prsOf) {
  const byCall = new Map();
  const bySession = new Map();
  for (const t of mains) {
    const own = { calls: t.calls.map((c) => c.id), sessions: [path.basename(t.file ?? '', '.jsonl')], prs: prsOf(t) };
    const parts = [own, ...new Set(own.calls.map((id) => byCall.get(id)).filter(Boolean))];
    const all = { calls: parts.flatMap((p) => p.calls), sessions: parts.flatMap((p) => p.sessions), prs: parts.flatMap((p) => p.prs) };
    for (const id of all.calls) byCall.set(id, all);
    for (const id of all.sessions) bySession.set(id, all);
  }
  return { byCall, bySession };
}

// `mains` still holds the copied transcripts that `kept` (the deduped mains) dropped, so
// the subagents of a copy find their session. A subagent whose main transcript is not in
// `mains` (unreadable, or outside the window) is in neither sum: its session is unknown.
export function costPerMergedPr({ merged, mains, kept, subs, usdOf }) {
  if (!merged) {
    return { costUsd: null, prCost: { coveredPrs: null, mergedPrs: null, coveredSessions: null, coveredUsd: null, sessionsWithoutPr: null, usdWithoutPr: null } };
  }
  const idsBySlug = new Map();
  for (const { entry, id } of merged) idsBySlug.set(entry.session, [...(idsBySlug.get(entry.session) ?? []), id]);
  const prsOf = (t) => [...(t.sessionLinks ?? [])].flatMap((slug) => idsBySlug.get(slug) ?? []);
  const { byCall, bySession } = conversations(mains, prsOf);
  const usd = { covered: 0, without: 0 };
  const add = (t, talk) => { usd[talk.prs.length ? 'covered' : 'without'] += usdOf.get(t) ?? 0; };
  for (const t of kept) add(t, byCall.get(t.calls[0].id));
  for (const t of subs) {
    const talk = bySession.get(path.basename(path.dirname(path.dirname(t.file ?? ''))));
    if (talk) add(t, talk);
  }
  const talks = [...new Set(byCall.values())];
  const coveredPrs = new Set(talks.flatMap((c) => c.prs)).size;
  const coveredSessions = talks.filter((c) => c.prs.length).length;
  return {
    // Divided before rounding, so a small total does not lose its per-PR share.
    costUsd: coveredPrs ? usd4(usd.covered / coveredPrs) : null,
    prCost: {
      coveredPrs,
      mergedPrs: new Set(merged.map((p) => p.id)).size,
      coveredSessions,
      coveredUsd: usd4(usd.covered),
      sessionsWithoutPr: talks.length - coveredSessions,
      usdWithoutPr: usd4(usd.without),
    },
  };
}

export function prCostRows(c) {
  const known = c.mergedPrs !== null;
  return [
    ['cost per merged PR covers', known ? `${c.coveredPrs} of ${c.mergedPrs} merged PRs, any repository` : null],
    ['sessions without a merged PR', known ? `${c.sessionsWithoutPr} sessions, ${c.usdWithoutPr} USD` : null],
  ];
}
