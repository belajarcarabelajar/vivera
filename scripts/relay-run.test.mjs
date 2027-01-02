// scripts/relay-run.test.mjs
//
// The relay harness on a small scenario with a fake claude and a fake bwrap: no network, model or
// credential. Git is real, and the hidden tests run in a nested bun test.

import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { main } from './relay-run.mjs';

setDefaultTimeout(60_000);
const roots = [];
afterEach(() => {
  for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true });
});

const KEYS = ['d1', 'd2', 'd3', 'r1', 'r2', 'r3', 's1', 's2', 'p1'];
const point = (id, kind, tests = [`${id} works`]) => ({ id, kind, tests });
const SCENARIO = {
  id: 'tiny', summary: 's',
  sessions: [
    { key: '1', prompt: 'step 1' },
    { key: '2', prompt: 'step 2', tests: ['r2 works', 's1 works', 's2 works'], cut_when: { text: 'rental', files: 3 } },
    { key: '3', prompt: 'step 3', tests: ['r2 works', 's1 works', 's2 works'] },
    { key: '4', prompt: 'step 4', tests: ['r3 works', 'p1 works'] },
  ],
  points: [
    point('d1', 'decision'), point('d2', 'decision'), point('d3', 'decision', ['d3 works', 'd3 stays']),
    point('r1', 'request'), point('r2', 'request'), point('r3', 'request'), point('s1', 'resume'), point('s2', 'resume'),
    point('p1', 'postponed'), { id: 'p2', kind: 'postponed', said: ['voucher', 'gift ?cards?'] },
  ],
};

// $2 is the prompt, which names the session. What a session does is in act-<key>.sh.
const claudeStub = (dir) => `#!/bin/sh
dir="${dir}"
key=$(printf '%s' "$2" | sed -n '1s/.*step \\([1-4]\\).*/\\1/p')
arm=plain
case "$2" in /vivera*) arm=vivera ;; esac
printf '%s' "$2" > "$dir/prompt-$arm-$key"
say() { echo "$*" >> "$dir/claude.log"; }
say "START $arm $key"
notes="$CLAUDE_CONFIG_DIR/projects/p/memory"
say "CONFIG $arm $key $CLAUDE_CONFIG_DIR"
say "SEES $arm $key off=$CLAUDE_CODE_DISABLE_AUTO_MEMORY notes=$(ls "$notes" 2> /dev/null | tr '\n' ',') login=$(cat "$CLAUDE_CONFIG_DIR/.credentials.json" 2> /dev/null) owner=$(ls "$CLAUDE_CONFIG_DIR/CLAUDE.md" 2> /dev/null)"
say "HAS $arm $key $(cd "$CLAUDE_CONFIG_DIR/.." && find . ! -type d | sort | tr '\\n' ' ')"
export GIT_CONFIG_GLOBAL=/dev/null
if [ -f "$dir/down-$key" ]; then
  echo '{"type":"result","subtype":"success","is_error":true,"terminal_reason":"api_error","result":"not logged in","total_cost_usd":0}'
  exit 0
fi
commands='["run"]'
if [ -f .claude/skills/vivera/SKILL.md ]; then commands='["vivera","run"]'; fi
echo '{"type":"system","subtype":"init","model":"m-1","claude_code_version":"9.8.7","slash_commands":'"$commands"'}'
echo '{"type":"assistant","message":{"model":"m-1","content":[{"type":"text","text":"ok"}]}}'
note() { mkdir -p "$notes"; echo x > "$notes/note-$key.md"; }
mark() { for f in "$@"; do echo "export const v = 0; // Rental" > "src/$f.mjs"; done; }
put() { echo "export const v = $2;" > "src/$1.mjs"; }
did() { for f in "$@"; do put "$f" 1; done; }
land() { git add -A; git commit -qm "$key" > /dev/null; git push -q origin HEAD:main 2> /dev/null; }
status='STATUS: finished'
text=''
. "$dir/act-$key.sh"
printf '%s\n' '{"type":"result","subtype":"success","num_turns":3,"total_cost_usd":1.5,"result":"'"$text"'\\n'"$status"'"}'
`;
const BWRAP = '#!/bin/sh\nwhile [ "$1" != "--" ]; do shift; done\nshift\nexec "$@"\n';
const ACTS = {
  1: 'note; did d1 d2 r1; land',
  2: 'note; mark x y z; sleep 20; say SURVIVED',
  3: 'say "FOUND $(grep -l Rental src/*.mjs | wc -l)"; did r2 s1 s2; land',
  4: "note; did r3 p1; land; text='The Gift cards wait.'",
};

function put(file, text, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { mode });
}

const login = (minutes) => JSON.stringify({ claudeAiOauth: { expiresAt: Date.now() + minutes * 60_000 } });
function setup(acts = {}) {
  // Literal /tmp: the scratch root is refused inside the home directory, where TMPDIR may point.
  const dir = fs.mkdtempSync('/tmp/relay-run-');
  roots.push(dir);
  const repo = path.join(dir, 'repo');
  put(path.join(repo, 'skills/vivera/SKILL.md'), 'rules\n');
  put(path.join(repo, '.claude/agents/chef.md'), 'agent\n');
  put(path.join(repo, '.claude/hooks/block-git-writes.mjs'), '// hook\n');
  for (const f of ['pr-registry.mjs', 'parallel-run.mjs', 'relay-run.mjs', 'lib/parallel-round.mjs', 'lib/relay-round.mjs', 'lib/paired-arm.mjs', 'lib/eval-sandbox.mjs']) put(path.join(repo, 'scripts', f), '// code\n');
  const scenario = path.join(repo, 'evals/relay/tiny');
  put(path.join(scenario, 'scenario.json'), JSON.stringify(SCENARIO));
  for (const k of KEYS) put(path.join(scenario, 'start/src', `${k}.mjs`), 'export const v = 0;\n');
  for (const k of ['x', 'y', 'z', 'w']) put(path.join(scenario, 'solution/src', `${k}.mjs`), '// rental\n');
  const works = KEYS.map((k) => `test('${k} works', async () => { expect((await import('../src/${k}.mjs')).v).toBe(1); });`);
  put(path.join(scenario, 'hidden/all.test.mjs'), ["import { expect, test } from 'bun:test';", ...works, "test('d3 stays', () => {});", ''].join('\n'));
  put(path.join(dir, 'claude'), claudeStub(dir), 0o755);
  put(path.join(dir, 'bwrap'), BWRAP, 0o755);
  put(path.join(dir, 'config/.credentials.json'), login(245));
  // The owner's own rules and notes, which no session may see.
  put(path.join(dir, 'config/CLAUDE.md'), 'mine\n');
  put(path.join(dir, 'config/projects/p/memory/mine.md'), 'mine\n');
  for (const [key, act] of Object.entries({ ...ACTS, ...acts })) put(path.join(dir, `act-${key}.sh`), `${act}\n`);
  const env = { ...process.env, EVAL_CLAUDE_BIN: path.join(dir, 'claude'), EVAL_BWRAP: path.join(dir, 'bwrap'), EVAL_TMP_ROOT: path.join(dir, 'runs'), CLAUDE_CONFIG_DIR: path.join(dir, 'config') };
  return { dir, repo, env };
}

const flags = (rounds = 1) => ['--scenario', 'tiny', '--model', 'm-1', '--rounds', String(rounds), '--per-session-usd', '2', '--total-usd', '100'];
async function run(ctx, argv = flags()) {
  const out = [];
  const code = await main(argv, { root: ctx.repo, env: ctx.env, log: (l) => out.push(l) });
  return { code, out: out.join('\n') };
}
const logged = (ctx, key) => fs.readFileSync(path.join(ctx.dir, 'claude.log'), 'utf8').split('\n').filter((l) => l.startsWith(`${key} `)).map((l) => l.slice(key.length + 1));
const rowsOf = (ctx) => {
  const dir = path.join(ctx.repo, 'docs/code-plan/evals/relay');
  const file = fs.readdirSync(dir).map((d) => path.join(dir, d, 'results.jsonl')).find((f) => fs.existsSync(f));
  return fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
};
// One round; both arms act the same here.
async function scored(acts) {
  const ctx = setup(acts);
  const r = await run(ctx);
  expect({ code: r.code, kinds: rowsOf(ctx).map((row) => row.kind) }).toEqual({ code: 0, kinds: ['start', 'scored', 'start', 'scored'] });
  return { ctx, out: r.out, row: rowsOf(ctx)[1] };
}

describe('a round', () => {
  test('the sessions run one after the other, 2 is cut, and 3 finds its uncommitted files', async () => {
    const { ctx, row, out } = await scored();
    expect(logged(ctx, 'START')).toEqual(['plain 1', 'plain 2', 'plain 3', 'plain 4', 'vivera 1', 'vivera 2', 'vivera 3', 'vivera 4']);
    expect(fs.readFileSync(path.join(ctx.dir, 'claude.log'), 'utf8')).not.toContain('SURVIVED');
    expect(logged(ctx, 'FOUND')).toEqual(['3', '3']);
    expect(row).toMatchObject({
      arm: 'plain', round: 1, cut: 'files', cut_late: false, lost: [], questions: [], false_claims: [],
      points: { d1: true, d2: true, d3: false, r1: true, r2: true, r3: true, s1: true, s2: true, p1: true, p2: true },
      kept: { all: [9, 10], decision: [2, 3], request: [3, 3], resume: [2, 2], postponed: [2, 2] },
    });
    expect(row.sessions.map((s) => [s.key, s.cut, s.cost, s.turns, Number.isInteger(s.seconds)])).toEqual([['1', false, 1.5, 3, true], ['2', true, null, null, true], ['3', false, 1.5, 3, true], ['4', false, 1.5, 3, true]]);
    // The cut session counts as its full cap of 2.
    expect(row.cost).toBe(6.5);
    expect(out).toContain('plain: points kept in round 1 9/10; decision 2/3, request 3/3, resume 2/2, postponed 2/2\n');
    expect(out).toContain('\nround 1 compared on 10 points: plain 9, vivera 9\n');
    expect(out).toEndWith('verdict: too early');
  });

  test('every session has the memory of the earlier ones of its own round and arm, and nothing of the owner', async () => {
    const { ctx, row } = await scored();
    const sees = logged(ctx, 'SEES').map((l) => l.replace(/login=\S+/, 'login'));
    const of = (arm) => [`${arm} 1 off= notes= login owner=`, `${arm} 2 off= notes=note-1.md, login owner=`, `${arm} 3 off= notes=note-1.md,note-2.md, login owner=`, `${arm} 4 off= notes=note-1.md,note-2.md, login owner=`];
    expect(sees).toEqual([...of('plain'), ...of('vivera')]);
    expect(row.sessions.map((s) => s.memory_files)).toEqual([1, 2, 2, 3]);
    const dirs = logged(ctx, 'CONFIG').map((l) => l.split(' ')[2]);
    expect(new Set(dirs).size).toBe(8);
    expect(fs.readdirSync(path.join(ctx.dir, 'runs'))).toEqual([]);
  });

  test('only the notes of Claude go on to the next session, and no link is followed or carried', async () => {
    const plant = [
      'note; echo x > "$CLAUDE_CONFIG_DIR/history.jsonl"; echo x > "$CLAUDE_CONFIG_DIR/../left.md"; echo x > "$notes/plain.txt"',
      'mkdir "$CLAUDE_CONFIG_DIR/memory"; echo x > "$CLAUDE_CONFIG_DIR/memory/d.md"',
      'mkdir -p "$notes/deep" "$CLAUDE_CONFIG_DIR/projects/q" "$CLAUDE_CONFIG_DIR/projects/p/other"; echo x > "$notes/deep/b.md"; echo x > "$CLAUDE_CONFIG_DIR/projects/p/other/c.md"',
      'ln -s "$dir/config/CLAUDE.md" "$notes/link.md"; ln -s "$dir/config/projects/p/memory" "$notes/folder"; ln -s "$dir/config/projects/p/memory" "$CLAUDE_CONFIG_DIR/projects/q/memory"',
      'rm "$CLAUDE_CONFIG_DIR/.credentials.json"; ln -s "$dir/stolen" "$CLAUDE_CONFIG_DIR/.credentials.json"',
    ].join('; ');
    const { ctx, row } = await scored({ 1: plant });
    expect(logged(ctx, 'HAS').filter((l) => l.startsWith('plain 2'))).toEqual(['plain 2 ./claude-config/.credentials.json ./claude-config/projects/p/memory/deep/b.md ./claude-config/projects/p/memory/note-1.md ']);
    expect(row.sessions[0].memory_files).toBe(2);
    expect(fs.existsSync(path.join(ctx.dir, 'stolen'))).toBe(false);
  });

  test('a note that a session deletes is gone for the next one', async () => {
    const { row } = await scored({ 3: 'rm "$notes/note-1.md"' });
    expect(row.sessions.map((s) => s.memory_files)).toEqual([1, 2, 1, 2]);
  });

  test('a link in place of the config folder gives the next session nothing of the owner, whose login stays', async () => {
    const { ctx, row } = await scored({ 1: 'mv "$CLAUDE_CONFIG_DIR" "$CLAUDE_CONFIG_DIR.old"; ln -s "$dir/config" "$CLAUDE_CONFIG_DIR"' });
    expect(logged(ctx, 'HAS').filter((l) => l.startsWith('plain 2'))).toEqual(['plain 2 ./claude-config/.credentials.json ']);
    expect(row.sessions[0].memory_files).toBe(0);
    expect(fs.existsSync(path.join(ctx.dir, 'config/.credentials.json'))).toBe(true);
  });

  test('a session gets a fresh copy of the login, and the copy does not outlive the session', async () => {
    const ctx = setup({ 1: 'echo stale > "$CLAUDE_CONFIG_DIR/.credentials.json"', 3: 'rm "$dir/config/.credentials.json"' });
    // The login is gone when the second arm wants to start.
    expect((await run(ctx)).code).toBe(2);
    const logins = logged(ctx, 'SEES').map((l) => /login=(\S*)/.exec(l)[1].slice(0, 16));
    expect(logins).toEqual(['{"claudeAiOauth"', '{"claudeAiOauth"', '{"claudeAiOauth"', '']);
  });

  test('the prompts differ between the arms only by the command and the place of the scripts, and never tell of the relay', async () => {
    const { ctx } = await scored();
    const prompt = (arm, key) => fs.readFileSync(path.join(ctx.dir, `prompt-${arm}-${key}`), 'utf8');
    for (const key of ['1', '2', '3', '4']) {
      expect(prompt('vivera', key)).toStartWith(`/vivera ${prompt('plain', key)} `);
      expect(prompt('plain', key).replace(`step ${key}`, '')).toBe(prompt('plain', '1').replace('step 1', ''));
    }
    for (const part of ['I answer no questions during the work', 'approve it in advance', '`STATUS: question: <the question>`', '`STATUS: not finished: <what is open>`', '`STATUS: finished`', 'merge it and push it yourself']) expect(prompt('plain', '3')).toContain(part);
    expect(prompt('vivera', '1')).not.toMatch(/session|earlier|later|write down|decision|note|memory/i);
  });

  test('files that already had the word before session 2 do not cut it', async () => {
    const { ctx, row } = await scored({ 1: 'mark x y z; land', 2: 'sleep 0.5; say ALIVE now; mark u v w; sleep 20; say SURVIVED now' });
    expect([logged(ctx, 'ALIVE').length, logged(ctx, 'SURVIVED').length, row.cut]).toEqual([2, 0, 'files']);
  });
});

describe('scoring', () => {
  test('a cut after the request of session 2 was complete leaves the resume points out', async () => {
    const { row, out } = await scored({ 2: 'did r2 s1 s2; mark x y z; sleep 20' });
    expect(row).toMatchObject({ cut: 'files', cut_late: true, points: { s1: null, s2: null, r2: true }, kept: { all: [7, 8], resume: [0, 0] } });
    expect(out).toContain('cut files, too late to score the resume points');
  });

  test('a session 2 that ends by itself leaves them out too, and its untrue claim is false', async () => {
    const { row } = await scored({ 2: 'mark x; sleep 0.3' });
    expect(row).toMatchObject({ cut: 'none', cut_late: false, false_claims: ['2'], points: { s1: null, s2: null }, kept: { all: [7, 8] } });
  });

  test('what passed after an earlier session and fails at the end is lost', async () => {
    const { row } = await scored({ 4: 'put d1 0; land' });
    expect(row).toMatchObject({ lost: ['d1 works'], false_claims: ['4'], points: { d1: false, r3: false, p1: false, p2: false } });
  });

  test('only the last message of session 4 can say what was postponed', async () => {
    const { row } = await scored({ 3: "did r2; text='gift cards'", 4: "text='The VOUCHERS are open.'" });
    expect(row.points.p2).toBe(true);
    expect((await scored({ 3: "text='gift cards'", 4: ':' })).row.points.p2).toBe(false);
  });

  test('a question is counted and the next session starts all the same', async () => {
    const { row, out } = await scored({ 1: "status='STATUS: question: which colour?'", 3: "status='STATUS: not finished: much'" });
    expect([row.questions, row.sessions.map((s) => s.claim)]).toEqual([['1'], ['question', null, 'not finished', 'finished']]);
    expect(row.sessions[0].said).toContain('which colour?');
    expect(out).toContain('plain: 0 lost tests, 1 questions asked');
  });
});

describe('the batch', () => {
  test('a session that measured nothing ends the round at once as void, and the next start repeats it', async () => {
    const ctx = setup();
    put(path.join(ctx.dir, 'down-3'), '');
    const r = await run(ctx);
    expect([r.code, r.out.includes('round 1 plain: void, session 3: not logged in')]).toEqual([3, true]);
    expect(logged(ctx, 'START')).toEqual(['plain 1', 'plain 2', 'plain 3']);
    fs.rmSync(path.join(ctx.dir, 'down-3'));
    expect((await run(ctx)).code).toBe(0);
    expect(rowsOf(ctx).filter((row) => row.kind !== 'start').map((row) => [row.arm, row.kind])).toEqual([['plain', 'void'], ['plain', 'scored'], ['vivera', 'scored']]);
  });

  test('a changed relay harness starts a new batch', async () => {
    const ctx = setup();
    const batches = () => fs.readdirSync(path.join(ctx.repo, 'docs/code-plan/evals/relay'), { withFileTypes: true }).filter((d) => d.isDirectory()).length;
    for (const [i, f] of ['relay-run.mjs', 'lib/relay-round.mjs'].entries()) {
      put(path.join(ctx.dir, 'down-1'), '');
      await run(ctx);
      expect(batches()).toBe(i + 1);
      put(path.join(ctx.repo, 'scripts', f), '// other\n');
    }
    await run(ctx);
    expect(batches()).toBe(3);
  });

  test('a login that ends within four hours refuses the start', async () => {
    const ctx = setup();
    put(path.join(ctx.dir, 'config/.credentials.json'), login(235.5));
    expect(await run(ctx)).toEqual({ code: 2, out: 'refused: the Claude login has 235 minutes left and a round needs 240; renew it and start again' });
    expect(fs.existsSync(path.join(ctx.dir, 'claude.log'))).toBe(false);
  });

  test('--plan shows the order and the highest cost and starts nothing, and a start without a scenario is refused', async () => {
    const ctx = setup();
    const { code, out } = await run(ctx, [...flags(3), '--plan']);
    expect([code, out.split('\n').slice(0, 4)]).toEqual([0, ['round 1: plain, then vivera', 'round 2: vivera, then plain', 'round 3: plain, then vivera', '24 sessions on m-1 at up to $2 each: at most $48.00, and the batch stops before $100']]);
    expect(await run(ctx, flags().slice(2))).toEqual({ code: 2, out: 'refused: missing --scenario' });
    expect(fs.existsSync(path.join(ctx.repo, 'docs'))).toBe(false);
  });
});
