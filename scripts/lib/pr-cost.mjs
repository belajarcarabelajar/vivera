// scripts/lib/pr-cost.mjs
//
// Cost per merged pull request for session-metrics. The PR registry stores no
// Claude Code session id, so a transcript is linked to a registry session by its
// own tool calls: a Bash command or REPL script that runs pr-registry.mjs with
// claim --session <slug>, open <slug>, pr <slug>, or state <slug>. A slug held in a
// shell or script variable is not resolved, so such a session stays unlinked.
//
// Only sessions linked to a merged pull request are divided by the pull requests
// linked to them; the coverage counts say how much of the registry that is.

import path from 'node:path';

const VERBS = 'claim|open|pr|state';
// What may stand in front of a command that really runs, so an rg pattern, an echo, or a
// commit message that only mentions one links nothing.
const START = String.raw`(?:^|[\n;&|({]|\$\x60|\$\(\s*['"\x60]|command:\s*['"\x60])\s*`;
const PREFIX = String.raw`(?:(?:do|then|else|if|!)\s+)*(?:\w+=(?:'[^']*'|"[^"]*"|[^\s'"]*)\s+)*(?:timeout\s+\S+\s+)?`;
const RUN = String.raw`(?:\S*\/)?bun\s+["']?(?:[^\s"']*\/)?pr-registry\.mjs["']?\s+(${VERBS})[ \t]+`;
// A lookahead, so the arguments of one command never swallow the next command on its line.
const ARGS = String.raw`(?=((?:"[^"\n]*"|'[^'\n]*'|[^\n;&|\x60])*))`;
const COMMAND_RE = new RegExp(START + PREFIX + RUN + ARGS, 'g');
const TOKEN_RE = /"[^"]*"|'[^']*'|\S+/g;
// The slug ends at a quote, a closing bracket, or the end, so slug$X never links slug.
const SLUG_RE = /^["']?([\w.-]+)(?:["'`)]|$)/;
// The flags of these verbs that take no value (BOOLEAN_FLAGS in pr-registry.mjs).
const NO_VALUE = new Set(['--worktree', '--draft']);

function slugArg(verb, args) {
  const tokens = args.match(TOKEN_RE) ?? [];
  for (let i = 0; i < tokens.length; i++) {
    const isFlag = tokens[i].startsWith('--');
    if (verb === 'claim' ? tokens[i] === '--session' : !isFlag) {
      return SLUG_RE.exec(tokens[verb === 'claim' ? i + 1 : i] ?? '')?.[1] ?? null;
    }
    if (isFlag && !NO_VALUE.has(tokens[i])) i++;
  }
  return null;
}

// Adds the registry slugs one tool_use block names to `links`.
export function addSessionLinks(links, use) {
  const text = use?.name === 'Bash' ? use.input?.command : use?.name === 'REPL' ? use.input?.code : null;
  if (typeof text !== 'string' || !text.includes('pr-registry.mjs')) return;
  for (const [, verb, args] of text.replace(/\\\n/g, ' ').matchAll(COMMAND_RE)) {
    const slug = slugArg(verb, args);
    if (slug) links.add(slug);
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
// included. Two items share an id when they are the same pull request.
export function mergedPrList(registry, isInWindow) {
  const list = (registry.sessions ?? []).flatMap((entry) => [{ number: entry.pr, merged_at: entry.merged_at }, ...(entry.extra_prs ?? [])]
    .filter((p) => p.merged_at && isInWindow(p.merged_at))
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
  const sessionId = (t) => path.basename(t.file ?? '', '.jsonl');
  const isCovered = new Map(mains.map((t) => [sessionId(t), prsOf(t).length > 0]));
  const usd = { covered: 0, without: 0 };
  const add = (t, covered) => { usd[covered ? 'covered' : 'without'] += usdOf.get(t) ?? 0; };
  for (const t of kept) add(t, isCovered.get(sessionId(t)));
  for (const t of subs) {
    const id = path.basename(path.dirname(path.dirname(t.file ?? '')));
    if (isCovered.has(id)) add(t, isCovered.get(id));
  }
  const coveredPrs = new Set(kept.flatMap(prsOf)).size;
  const coveredSessions = kept.filter((t) => isCovered.get(sessionId(t))).length;
  return {
    // Divided before rounding, so a small total does not lose its per-PR share.
    costUsd: coveredPrs ? usd4(usd.covered / coveredPrs) : null,
    prCost: {
      coveredPrs,
      mergedPrs: new Set(merged.map((p) => p.id)).size,
      coveredSessions,
      coveredUsd: usd4(usd.covered),
      sessionsWithoutPr: kept.length - coveredSessions,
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
