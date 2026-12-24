import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { addSessionLinks } from './pr-cost.mjs';
import { summarize } from '../session-metrics.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'session-metrics.mjs');
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_CEILING_DIRECTORIES: os.tmpdir() };
const REG = 'bun scripts/pr-registry.mjs';
const bash = (command) => ({ type: 'tool_use', name: 'Bash', input: { command } });
const repl = (code) => ({ type: 'tool_use', name: 'REPL', input: { code } });
const linksOf = (...uses) => {
  const links = new Set();
  for (const use of uses) addSessionLinks(links, use);
  return [...links];
};

const dirs = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('addSessionLinks', () => {
  test.each([
    ['claim', `${REG} claim --plan 2026-10-01-x --session alpha`],
    ['claim with a flag before --session', `${REG} claim --worktree --session alpha --plan x`],
    ['open', `${REG} open alpha --title "feat: a; b" --body-file /tmp/b.md`],
    ['open with the flags first', `${REG} open --draft --title "feat: a; b" alpha`],
    ['pr', `${REG} pr alpha --number 42`],
    ['state', `${REG} state 'alpha' merged`],
    ['a chained command', `cd /x && FOO='a b' timeout 60 bun /x/vivera/scripts/pr-registry.mjs state alpha open | tail -3`],
    ['a line continuation', `${REG} claim \\\n  --plan x \\\n  --session alpha`],
    ['a loop body', `for i in 1 2; do ${REG} state alpha open; done`],
    ['a condition', `if ! ${REG} state alpha open; then echo no; fi`],
    ['a subshell', `(cd /x && ${REG} state alpha open)`],
    ['a quoted command substitution', `echo "got $(${REG} state alpha open) now"`],
    ['a command after a heredoc', `cat > b.md <<'EOF'\nit's "text\n${REG} state beta open\nEOF\n${REG} open alpha --body-file b.md`],
    ['a command after a heredoc with an escaped delimiter', `cat > b.md <<\\EOF\nit's "text\n${REG} state beta open\nEOF\n${REG} open alpha --body-file b.md`],
    ['a command after a heredoc with a dotted delimiter', `cat > b.md <<'END.MD'\nit's "text\n${REG} state beta open\nEND.MD\n${REG} open alpha --body-file b.md`],
    ['a command on the heredoc line', `cat > b.md <<EOF && ${REG} open alpha\n${REG} open beta\nEOF`],
    ['a command after a comment that ends in a backslash', `ls # x \\\n${REG} state alpha open`],
    ['a command after a comment', `ls # don't stop\n${REG} state alpha open`],
    ['bun run with the script path', 'bun run scripts/pr-registry.mjs state alpha merged'],
    ['bun run pr:claim', 'bun run pr:claim --plan p --session alpha'],
    ['bun run pr:claim behind --', 'bun run pr:claim -- --plan p --session alpha'],
  ])('reads the slug from a Bash %s', (_, command) => {
    expect(linksOf(bash(command))).toEqual(['alpha']);
  });

  test('reads every command of a REPL script', () => {
    const code = [
      'const out = await $`bun scripts/pr-registry.mjs claim --plan x --session alpha`.text();',
      "await $('bun scripts/pr-registry.mjs pr beta --number 4'); await $('bun scripts/pr-registry.mjs state gamma verified');",
      'await $`cd ${W} && bun scripts/pr-registry.mjs state delta merged`;',
      "await tools.Bash({ command: 'bun scripts/pr-registry.mjs open epsilon' });",
    ].join('\n');
    expect(linksOf(repl(code))).toEqual(['alpha', 'beta', 'gamma', 'delta', 'epsilon']);
  });

  test('reads a REPL command with escapes, a nested template, and the other tool form', () => {
    const code = [
      "await $('cd /x\\nbun scripts/pr-registry.mjs state alpha open');",
      'await $`cd ${dir ?? `/x`} && bun scripts/pr-registry.mjs state beta open`;',
      'await tools.Bash({ description: "it runs", command: `bun scripts/pr-registry.mjs pr gamma --number 4` });',
    ].join('\n');
    expect(linksOf(repl(code))).toEqual(['alpha', 'beta', 'gamma']);
  });

  test.each([
    ['quoted text after a separator', `echo "done; ${REG} state alpha merged"`],
    ['an escaped substitution', `echo "\\$(${REG} state alpha merged)"`],
    ['quoted text in brackets', `echo "run (${REG} state alpha merged)"`],
    ['a search pattern', `rg "foo|${REG} open alpha" docs`],
    ['a commit message', `git commit -m "fix: x\n\n${REG} state alpha merged\n"`],
    ['a commit message from a heredoc', `git commit -m "$(cat <<'EOF'\nsay "hi\n${REG} state alpha merged\nEOF\n)"`],
    ['a heredoc body', `cat > body.md <<'EOF'\n${REG} state alpha merged\nEOF`],
    ['an indented heredoc body', `cat <<-EOF\n\t${REG} state alpha merged\n\tEOF`],
    ['a comment', `ls # later: x; ${REG} state alpha merged`],
    ['a printf text', `printf 'x\\n${REG} state alpha merged\\n'`],
    ['a printf text with a real newline', `printf 'x\n${REG} state alpha merged\n'`],
  ])('links nothing from %s', (_, command) => {
    expect(linksOf(bash(command))).toEqual([]);
  });

  test('links nothing from REPL text that is never run', () => {
    expect(linksOf(
      repl('const next = `\nbun scripts/pr-registry.mjs state alpha merged\n`; next'),
      repl("await write('n.md', 'x && bun scripts/pr-registry.mjs state alpha merged')"),
      repl("const line = 'await $`bun scripts/pr-registry.mjs state alpha merged`';"),
      repl('// await $`bun scripts/pr-registry.mjs state alpha merged`'),
      repl("const hook = { command: 'bun scripts/pr-registry.mjs state alpha merged' };"),
    )).toEqual([]);
  });

  test('a command that only mentions the registry, or names no slug, links nothing', () => {
    expect(linksOf(
      bash(`rg "${REG} claim --session alpha" docs`),
      bash(`echo ${REG} state alpha merged`),
      bash(`${REG} status`),
      bash(`${REG} surface alpha`),
      bash(`${REG} state $s merged`),
      repl("await $`rg 'bun scripts/pr-registry.mjs state alpha merged' docs`"),
      { type: 'tool_use', name: 'Write', input: { content: `${REG} state alpha merged` } },
      { type: 'tool_use', name: 'Bash' },
    )).toEqual([]);
  });
});

// Opus 5.5 input is 4 USD per million tokens and Haiku 4.5 input is 1, so 1000 input
// tokens cost 0.004 and 0.001. Every expected dollar below is worked by hand from that.
const TS = '2026-10-10T00:00:00Z';
let nextId = 0;
const call = (input, model = 'claude-opus-5-5') => ({ id: `m${nextId++}`, model, usage: { input_tokens: input }, tools: [], skills: [] });
const main = (name, slugs, ...calls) => ({ file: `/p/${name}.jsonl`, calls, firstTs: TS, sessionLinks: new Set(slugs) });
const sub = (mainName, ...calls) => ({ file: `/p/${mainName}/subagents/agent-${nextId++}.jsonl`, calls, firstTs: TS });
const pr = (session, number, extra) => ({ session, repo: '/x/vivera', pr: number, state: 'merged', merged_at: '2026-10-11T00:00:00Z', ...extra });
const open = { state: 'open', merged_at: null };
const sum = (sessions, mains, subs = [], window = {}) => summarize({ mains, subs, registry: sessions && { sessions }, fixes: null, window, repo: '/x/vivera' });

describe('cost per merged PR', () => {
  test('divides the cost of linked sessions, subagents included, by the merged PRs linked to them', () => {
    const s = sum(
      [pr('alpha', 1), pr('beta', 2, { repo: '/x/other' }), pr('gamma', 3, open), pr('unread', 4)],
      [main('a', ['alpha'], call(1000)), main('b', ['alpha', 'beta'], call(1000)), main('c', [], call(2000)), main('d', ['gamma', 'not-in-registry'], call(1000))],
      [sub('a', call(1000, 'claude-haiku-4-5')), sub('c', call(1000, 'claude-haiku-4-5'))],
    );
    // Covered: a 0.004 + its subagent 0.001 + b 0.004. Without a PR: c 0.008 + its subagent 0.001 + d 0.004.
    expect(s.prCost).toEqual({ coveredPrs: 2, mergedPrs: 3, coveredSessions: 2, coveredUsd: 0.009, sessionsWithoutPr: 2, usdWithoutPr: 0.013 });
    expect(s.perMergedPr.costUsd).toBe(0.0045);
    // The other rows still divide by the merged PRs of this repository: 7000 input tokens over 2.
    expect(s.mergedPrs).toBe(2);
    expect(s.perMergedPr.contextTokens).toBe(3500);
  });

  test('rounds after the division, so a small total keeps its per-PR share', () => {
    // 70 tokens cost 0.00028; over 2 pull requests that is 0.00014, not the 0.0002 of a rounded total.
    const s = sum([pr('alpha', 1), pr('beta', 2)], [main('a', ['alpha', 'beta'], call(70))]);
    expect(s.perMergedPr.costUsd).toBe(0.0001);
  });

  test('is null, never zero, when no merged PR is covered', () => {
    const s = sum([pr('alpha', 1)], [main('a', [], call(1000))]);
    expect(s.perMergedPr.costUsd).toBeNull();
    expect(s.prCost).toEqual({ coveredPrs: 0, mergedPrs: 1, coveredSessions: 0, coveredUsd: 0, sessionsWithoutPr: 1, usdWithoutPr: 0.004 });
  });

  test('is unknown in every field when the registry was not read', () => {
    const s = sum(null, [main('a', ['alpha'], call(1000))]);
    expect(s.perMergedPr.costUsd).toBeNull();
    expect(new Set(Object.values(s.prCost))).toEqual(new Set([null]));
  });

  test('each merged extra PR of a session counts as one more merged PR', () => {
    const extra_prs = [{ number: 8, state: 'merged', merged_at: '2026-10-11T01:00:00Z' }, { number: 9, state: 'open', merged_at: null }];
    const s = sum([pr('alpha', 1, { extra_prs }), pr('beta', 2, { ...open, extra_prs: [{ ...extra_prs[0], number: 10 }] })], [main('a', ['alpha'], call(1000))]);
    expect(s.mergedPrs).toBe(3);
    expect(s.prCost).toMatchObject({ coveredPrs: 2, mergedPrs: 3 });
    expect(s.perMergedPr.costUsd).toBe(0.002);
  });

  test('a record that repeats its own number in extra_prs counts that PR once', () => {
    const extra_prs = [{ number: 1, state: 'merged', merged_at: '2026-10-01T00:00:00Z' }];
    const s = sum([pr('alpha', 1, { extra_prs })], [main('a', ['alpha'], call(1000))]);
    expect(s.mergedPrs).toBe(1);
    expect(s.prCost).toMatchObject({ coveredPrs: 1, mergedPrs: 1 });
  });

  test('only a PR merged inside the window is covered', () => {
    const s = sum([pr('alpha', 1), pr('beta', 2, { merged_at: '2026-11-01T00:00:00Z' })], [main('a', ['alpha'], call(1000)), main('b', ['beta'], call(1000))], [], { since: '2026-10-05', until: '2026-10-12' });
    expect(s.prCost).toMatchObject({ coveredPrs: 1, mergedPrs: 1, coveredSessions: 1, sessionsWithoutPr: 1 });
  });

  test('two slots with one PR count once, but a number reused after the repository restarted counts again', () => {
    const s = sum(
      [pr('alpha', 1), pr('beta', 1, { repo: undefined, worktree: '/y/vivera-wt/beta', merged_at: '2026-10-11T00:20:00Z' }), pr('later', 1, { merged_at: '2026-12-07T00:00:00Z' })],
      [main('a', ['alpha', 'beta', 'later'], call(1000))],
    );
    expect(s.prCost).toMatchObject({ coveredPrs: 2, mergedPrs: 2 });
  });

  test('a copied transcript keeps its subagents covered, and a subagent without its main session is in neither sum', () => {
    const original = main('a', ['alpha'], call(1000));
    const s = sum([pr('alpha', 1)], [original, { ...original, file: '/p/b.jsonl' }], [sub('b', call(1000)), sub('gone', call(1000))]);
    expect(s.prCost).toEqual({ coveredPrs: 1, mergedPrs: 1, coveredSessions: 1, coveredUsd: 0.008, sessionsWithoutPr: 0, usdWithoutPr: 0 });
  });

  test('transcripts that share a call are one session, whatever their file names', () => {
    const [m1, m2, m3] = [call(1000), call(1000), call(1000)];
    const costOf = (first, second, third) => sum([pr('alpha', 1)], [
      main(first, [], m1), main(second, ['alpha'], m1, m2), main(third, [], m2, m3), main('unrelated', [], call(1000)),
    ], [sub(first, call(1000))]).prCost;
    // m1, m2, m3 and the subagent run: 4 calls of 0.004.
    const expected = { coveredPrs: 1, mergedPrs: 1, coveredSessions: 1, coveredUsd: 0.016, sessionsWithoutPr: 1, usdWithoutPr: 0.004 };
    expect(costOf('a', 'b', 'c')).toEqual(expected);
    expect(costOf('z', 'b', 'a')).toEqual(expected);
    expect(costOf('b', 'z', 'a')).toEqual(expected);
  });

  test('copies that no merged PR links to are one session without a PR', () => {
    const m1 = call(1000);
    const s = sum([pr('alpha', 1)], [main('a', [], m1), main('b', [], m1, call(1000))]);
    expect(s.prCost).toMatchObject({ coveredSessions: 0, sessionsWithoutPr: 1, usdWithoutPr: 0.008 });
  });
});

describe('CLI', () => {
  const run = (sessions, ...args) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-cost-'));
    dirs.push(root);
    const line = (id, content) => JSON.stringify({ type: 'assistant', timestamp: TS, message: { id, model: 'claude-opus-5-5', usage: { input_tokens: 1000 }, content } });
    const proj = path.join(root, 'projects');
    fs.mkdirSync(path.join(proj, 'a', 'subagents'), { recursive: true });
    fs.writeFileSync(path.join(proj, 'a.jsonl'), line('m1', [{ ...bash(`${REG} claim --plan x --session alpha`), id: 't1' }]) + '\n');
    fs.writeFileSync(path.join(proj, 'a', 'subagents', 'agent-1.jsonl'), line('s1', []) + '\n');
    fs.writeFileSync(path.join(proj, 'b.jsonl'), line('m2', []) + '\n');
    const registry = path.join(root, 'pr.registry.json');
    fs.writeFileSync(registry, JSON.stringify({ version: 1, sessions }));
    return spawnSync(process.execPath, [SCRIPT, '--repo', root, '--projects-dir', proj, '--registry', registry, ...args], { cwd: root, env: ENV, encoding: 'utf8' }).stdout;
  };

  test('links the transcripts it streams and prints the coverage rows', () => {
    const sessions = [pr('alpha', 1), pr('unread', 2)];
    expect(JSON.parse(run(sessions, '--json')).prCost).toEqual({ coveredPrs: 1, mergedPrs: 2, coveredSessions: 1, coveredUsd: 0.008, sessionsWithoutPr: 1, usdWithoutPr: 0.004 });
    const text = run(sessions);
    expect(text).toMatch(/per merged PR: API list-price USD\s+0\.008\n/);
    expect(text).toMatch(/cost per merged PR covers\s+1 of 2 merged PRs, any repository\n/);
    expect(text).toMatch(/sessions without a merged PR\s+1 sessions, 0\.004 USD\n/);
    expect(text).not.toContain('alpha');
  });

  test('prints n/a when no merged PR is covered', () => {
    expect(run([pr('unread', 2)])).toMatch(/per merged PR: API list-price USD\s+n\/a\n/);
  });
});
