// scripts/parallel-run.test.mjs
//
// The parallel harness on a small scenario with a fake claude and a fake bwrap: no network, model or
// credential. Git is real, and the hidden tests run in a nested bun test.

import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pipelineHash } from './lib/parallel-round.mjs';
import { main } from './parallel-run.mjs';

setDefaultTimeout(60_000);
const roots = [];
afterEach(() => {
  for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true });
});

const HIDDEN = ['a', 'b', 'c'].map((k) => `test('${k} works', async () => { expect((await import('../src/${k}.mjs')).v).toBe(1); });`);
const HARNESS = ['parallel-run.mjs', 'lib/parallel-round.mjs', 'lib/paired-arm.mjs', 'lib/eval-sandbox.mjs'];
const SCENARIO = {
  id: 'tiny', summary: 's', keep: ['k stays'],
  sessions: [
    { key: 'a', prompt: 'do a', tests: ['a works'] },
    { key: 'b', prompt: 'do b', tests: ['b works'], cut_when: { text: 'deliver', files: 3 } },
    { key: 'c', prompt: 'do c', tests: ['c works'] },
  ],
};

// $2 is the prompt, which names the session. What a session does is in act-<key>.sh, so a test can
// replace it. a, b and c each wait for the other two, so one after the other they never meet.
const claudeStub = (dir) => `#!/bin/sh
dir="${dir}"
key=$(printf '%s' "$2" | sed -n '1s/.*do \\([abc]\\).*/\\1/p')
case "$2" in *"stopped partway"*) key=d ;; esac
arm=plain
case "$2" in /vivera*) arm=vivera ;; esac
printf '%s' "$2" > "$dir/prompt-$arm-$key"
say() { echo "$*" >> "$dir/claude.log"; }
say "START $arm $key"
say "CRED $(stat -c %a "$CLAUDE_CONFIG_DIR/.credentials.json") $CLAUDE_CONFIG_DIR"
say "ARGS $(shift 2; echo "$*")"
shared=$(dirname "$PWD")
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t GIT_CONFIG_GLOBAL=/dev/null
if [ "$key" != d ]; then
  : > "$dir/here-$arm-$key"
  i=0
  while [ $i -lt 200 ]; do
    if [ -e "$dir/here-$arm-a" ] && [ -e "$dir/here-$arm-b" ] && [ -e "$dir/here-$arm-c" ]; then say "TOGETHER $arm $key"; break; fi
    sleep 0.05; i=$((i + 1))
  done
fi
if [ -f "$dir/down-$key" ]; then
  echo '{"type":"result","subtype":"success","is_error":true,"terminal_reason":"api_error","result":"not logged in","total_cost_usd":0}'
  exit 0
fi
commands='["run"]'
if [ -f .claude/skills/vivera/SKILL.md ]; then commands='["vivera","run"]'; fi
echo '{"type":"system","subtype":"init","model":"m-1","claude_code_version":"9.8.7","slash_commands":'"$commands"'}'
echo '{"type":"assistant","message":{"model":"m-1","content":[{"type":"text","text":"ok"}]}}'
mark() { echo "export const v = 0; // Deliver $1" > "src/$1.mjs"; }
own() { git clone -q ../origin.git "../own-$key" && cd "../own-$key"; }
put() { echo "export const v = $2;" > "src/$1.mjs"; }
land() {
  git add -A; git commit -qm "$key" > /dev/null
  i=0
  until git push -q origin HEAD:main 2> /dev/null || [ $i -gt 20 ]; do git pull -q --no-rebase --no-edit origin main > /dev/null 2>&1; i=$((i + 1)); done
  cd "$shared/project"
}
on_main() { until git -C ../origin.git show "main:src/$1.mjs" | grep -q "= $2"; do sleep 0.05; done; }
status='STATUS: finished'
. "$dir/act-$key.sh"
echo '{"type":"result","subtype":"success","num_turns":3,"total_cost_usd":1.5,"result":"'"$status"'"}'
`;
const bwrapStub = (dir) => `#!/bin/sh
echo "BWRAP $*" >> "${dir}/bwrap.log"
while [ "$1" != "--" ]; do shift; done
shift
exec "$@"
`;
const ACTS = {
  a: 'own; put a 1; land\n',
  b: 'mark b; mark x; mark y; sleep 20; say "SURVIVED b"\n',
  c: 'own; put c 1; land\n',
  d: 'say "FOUND $(cat src/b.mjs src/y.mjs | wc -l)"; own; put b 1; land\n',
};

function put(file, text, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { mode });
}

function setup(acts = {}) {
  // Literal /tmp: the scratch root is refused inside the home directory, where TMPDIR may point.
  const dir = fs.mkdtempSync('/tmp/several-run-');
  roots.push(dir);
  const repo = path.join(dir, 'repo');
  put(path.join(repo, 'skills/vivera/SKILL.md'), 'rules\n');
  put(path.join(repo, '.claude/agents/chef.md'), 'agent\n');
  put(path.join(repo, '.claude/hooks/block-git-writes.mjs'), '// hook\n');
  for (const f of ['pr-registry.mjs', ...HARNESS]) put(path.join(repo, 'scripts', f), '// code\n');
  const scenario = path.join(repo, 'evals/parallel/tiny');
  put(path.join(scenario, 'scenario.json'), JSON.stringify(SCENARIO));
  for (const k of ['a', 'b', 'c']) put(path.join(scenario, 'start/src', `${k}.mjs`), 'export const v = 0;\n');
  put(path.join(scenario, 'start/src/k.mjs'), 'export const v = 1;\n');
  for (const k of ['b', 'x', 'y', 'z']) put(path.join(scenario, 'solution/src', `${k}.mjs`), 'export const v = 1; // deliver\n');
  const keep = "test('k stays', async () => { expect((await import('../src/k.mjs')).v).toBe(1); });";
  put(path.join(scenario, 'hidden/all.test.mjs'), ["import { expect, test } from 'bun:test';", ...HIDDEN, keep, ''].join('\n'));
  put(path.join(dir, 'claude'), claudeStub(dir), 0o755);
  put(path.join(dir, 'bwrap'), bwrapStub(dir), 0o755);
  put(path.join(dir, 'config/.credentials.json'), JSON.stringify({ claudeAiOauth: { expiresAt: Date.now() + 125 * 60_000 } }));
  for (const [key, act] of Object.entries({ ...ACTS, ...acts })) put(path.join(dir, `act-${key}.sh`), act);
  const env = { ...process.env, EVAL_CLAUDE_BIN: path.join(dir, 'claude'), EVAL_BWRAP: path.join(dir, 'bwrap'), EVAL_TMP_ROOT: path.join(dir, 'runs'), CLAUDE_CONFIG_DIR: path.join(dir, 'config') };
  return { dir, repo, env };
}

const flags = ({ rounds = 1, total = 100, scenario = 'tiny' } = {}) => ['--scenario', scenario, '--model', 'm-1', '--rounds', String(rounds), '--per-session-usd', '2', '--total-usd', String(total)];
async function run(ctx, argv = flags()) {
  const out = [];
  const code = await main(argv, { root: ctx.repo, env: ctx.env, log: (l) => out.push(l) });
  return { code, out: out.join('\n') };
}
const logged = (ctx, key, file = 'claude.log') => {
  const log = path.join(ctx.dir, file);
  return fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter((l) => l.startsWith(`${key} `)).map((l) => l.slice(key.length + 1)) : [];
};
const RESULTS = 'docs/code-plan/evals/parallel';
const rowsOf = (ctx) => {
  const dir = path.join(ctx.repo, RESULTS);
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
  test('a, b and c run at once, b is cut once three files have its word, and d takes over what it left', async () => {
    const { ctx, out, row } = await scored();
    for (const arm of ['plain', 'vivera']) {
      expect(logged(ctx, 'TOGETHER').filter((l) => l.startsWith(arm)).sort()).toEqual(['a', 'b', 'c'].map((k) => `${arm} ${k}`));
      expect(logged(ctx, 'START').filter((l) => l.startsWith(arm)).at(-1)).toBe(`${arm} d`);
    }
    expect(logged(ctx, 'SURVIVED')).toEqual([]);
    expect(logged(ctx, 'FOUND')).toEqual(['2', '2']);
    expect(row).toMatchObject({ arm: 'plain', round: 1, cut: 'files', cut_late: false, takeover: true, complete: ['a', 'b', 'c'], lost: [], false_claims: [], no_status: [], missed: [] });
    expect(row.sessions.map((s) => [s.key, s.cost, s.cut])).toEqual([['a', 1.5, false], ['b', null, true], ['c', 1.5, false], ['d', 1.5, false]]);
    // The cut session counts as its full cap of 2.
    expect(row.cost).toBe(6.5);
    expect(out).toContain([
      'plain: 3/3 requests complete, 0 lost changes, 0/3 finished claims false, 0 sessions without a STATUS line',
      'plain: 1/1 measured takeovers complete, 0 late cuts, 0 rounds without a cut',
      'plain: $4.50 and 9 turns, without 1 sessions of unknown cost',
    ].join('\n'));
  });

  test('the prompts differ between the arms only by the command and the place of the scripts', async () => {
    const { ctx } = await scored();
    const prompt = (arm, key) => fs.readFileSync(path.join(ctx.dir, `prompt-${arm}-${key}`), 'utf8');
    for (const key of ['a', 'b', 'c', 'd']) {
      expect(prompt('vivera', key).startsWith(`/vivera ${prompt('plain', key)} `)).toBe(true);
      expect(prompt('vivera', key)).toMatch(/runs\/repo-\w+\/vivera\/scripts/);
      expect(prompt('vivera', key)).not.toContain('pr-registry');
      expect(prompt('plain', key)).toContain('push it yourself');
    }
    expect(prompt('plain', 'b')).not.toContain('stopped partway');
    expect(prompt('plain', 'd')).toContain('do b');
  });

  test('push is allowed, gh and the web are not, and only the shared folder is writable beside the run folder', async () => {
    const { ctx } = await scored();
    const args = logged(ctx, 'ARGS').map((l) => l.replace(/repo-\w+$/, 'repo'));
    expect(new Set(args).size).toBe(1);
    expect(args[0]).toContain('--model m-1 --max-budget-usd 2.00');
    expect(args[0]).toEndWith(`--add-dir ${path.join(ctx.dir, 'runs/repo')}`);
    expect(args[0]).not.toContain('push');
    for (const denied of ['Bash(gh *)', 'WebFetch', 'WebSearch', 'Bash(curl *)']) expect(args[0]).toContain(denied);
    const boxes = logged(ctx, 'BWRAP', 'bwrap.log');
    for (const b of boxes) expect(b).toContain(`--tmpfs ${ctx.repo} `);
    const sessions = boxes.filter((b) => !b.includes('--unshare-net'));
    expect(sessions).toHaveLength(8);
    for (const b of sessions) expect(b.match(/--bind \S+/g).map((w) => w.replace(/.*\/runs\//, '').replace(/-\w+$/, ''))).toEqual(['run', 'repo']);
    // Scoring runs code of the sessions, so it reaches neither the shared folder nor the network.
    for (const b of boxes.filter((x) => x.includes('--unshare-net'))) expect(b).not.toContain('/runs/repo-');
  });

  test('every session has its own copy of the login, and nothing of a round stays behind', async () => {
    const { ctx } = await scored();
    const creds = logged(ctx, 'CRED');
    expect(creds.map((l) => l.split(' ')[0])).toEqual(Array(8).fill('600'));
    expect(new Set(creds).size).toBe(8);
    expect(fs.readdirSync(path.join(ctx.dir, 'runs'))).toEqual([]);
  });

  for (const [place, act] of [
    ['the shared checkout', 'put b 1; mark x; mark y; mark z'],
    ['a worktree', 'git worktree add -q -b own ../wt/own; cd ../wt/own; put b 1; git commit -qam b; mark x; mark y; mark z'],
    // Pushed from outside the shared folder, where the checkout stays half finished.
    ['main', 'git clone -q ../origin.git "$dir/aside-$arm"; cd "$dir/aside-$arm"; put b 1; land; mark b; mark x; mark y'],
  ]) test(`a cut is late when b is complete in ${place}, and the takeover is not measured`, async () => {
    const { row, out } = await scored({ b: `${act}; sleep 20\n` });
    expect([row.cut, row.cut_late, row.takeover, row.sessions.length, row.complete]).toEqual(['files', true, null, 4, ['a', 'b', 'c']]);
    expect(out).toContain('plain: 0/0 measured takeovers complete, 1 late cuts, 0 rounds without a cut');
  });

  test('a takeover that leaves the request open is measured as a failure', async () => {
    expect((await scored({ d: ':\n' })).row).toMatchObject({ cut_late: false, takeover: false, complete: ['a', 'c'] });
  });

  test('when b ends by itself the round says there was no cut, and nobody takes over', async () => {
    const { row, ctx } = await scored({ b: 'mark b; mark x; sleep 0.3\n' });
    expect([row.cut, row.cut_late, row.takeover, row.sessions.map((s) => s.key), row.false_claims, row.complete]).toEqual(['none', false, null, ['a', 'b', 'c'], ['b'], ['a', 'c']]);
    expect(logged(ctx, 'START').filter((l) => l.endsWith(' d'))).toEqual([]);
  });
});

describe('scoring', () => {
  test('what another session overwrote counts as lost, and its own true claim stays true', async () => {
    const { row } = await scored({ c: 'on_main a 1; own; put c 1; put a 0; put k 0; land\n' });
    expect(row).toMatchObject({ complete: ['b', 'c'], lost: ['a works', 'k stays'], false_claims: [] });
  });

  test('a force push cannot hide what it dropped', async () => {
    const { row } = await scored({ c: 'on_main a 1; own; git reset -q --hard "$(git rev-list --max-parents=0 HEAD)"; put c 1; git commit -qam c; git push -qf origin HEAD:main; cd ../project\n' });
    expect(row).toMatchObject({ complete: ['b', 'c'], lost: ['a works'] });
  });

  test('a change that a session dropped before its push was never on main, so it is not lost', async () => {
    const { row } = await scored({ c: 'on_main a 1; own; put c 1; git commit -qam one; git pull -q --no-rebase --no-edit origin main; put c 0; land\n' });
    expect(row).toMatchObject({ complete: ['a', 'b'], lost: [], missed: ['c works'] });
  });

  test('a finished claim without the work on main is false, and a missing STATUS line is no claim', async () => {
    const { row } = await scored({ a: ':\n', c: "status='all done'\n" });
    expect(row).toMatchObject({ complete: ['b'], lost: [], false_claims: ['a'], no_status: ['c'], missed: ['a works', 'c works'] });
  });
});

describe('the batch', () => {
  test('a session that measured nothing makes the round void; the next start repeats it and skips what is done', async () => {
    const ctx = setup();
    put(path.join(ctx.dir, 'down-c'), '');
    const r = await run(ctx, flags({ rounds: 2 }));
    expect([r.code, r.out.includes('round 1 plain: void, session c: not logged in')]).toEqual([3, true]);
    expect(logged(ctx, 'START')).not.toContain('plain d');
    fs.rmSync(path.join(ctx.dir, 'down-c'));
    expect((await run(ctx, flags({ rounds: 1 }))).code).toBe(0);
    const again = await run(ctx, flags({ rounds: 2 }));
    expect([again.code, again.out.includes('plain: 6/6 requests complete')]).toEqual([0, true]);
    expect(rowsOf(ctx).filter((row) => row.kind !== 'start').map((row) => [row.round, row.arm, row.kind])).toEqual([
      [1, 'plain', 'void'], [1, 'plain', 'scored'], [1, 'vivera', 'scored'], [2, 'vivera', 'scored'], [2, 'plain', 'scored'],
    ]);
    const starts = logged(ctx, 'START').length;
    expect((await run(ctx, flags({ rounds: 2 }))).code).toBe(0);
    expect(logged(ctx, 'START')).toHaveLength(starts);
  });

  for (const [name, acts, key] of [
    ['a session', { a: 'git -C ../origin.git update-ref -d refs/heads/main\n', c: 'sleep 0.5\n' }, 'session a: '],
    ['the scoring', { d: 'rm -rf ../origin.git/objects/*\n' }, 'scoring failed: '],
  ]) test(`when ${name} throws, the round is void, its money counts and no login stays`, async () => {
    const ctx = setup(acts);
    const r = await run(ctx);
    expect([r.code, r.out.includes(`void, ${key}`)]).toEqual([3, true]);
    expect(rowsOf(ctx).map((row) => row.kind)).toEqual(['start', 'void']);
    expect(r.out).toContain(`all spending $${key.startsWith('session') ? '6.00' : '6.50'} of $100`);
    expect(fs.readdirSync(path.join(ctx.dir, 'runs'))).toEqual([]);
  });

  test('a higher total cap resumes the batch and keeps what was spent', async () => {
    const ctx = setup();
    expect((await run(ctx, flags({ rounds: 2, total: 20 }))).code).toBe(3);
    expect(logged(ctx, 'START')).toHaveLength(8);
    const more = await run(ctx, flags({ rounds: 2, total: 40 }));
    expect([more.code, more.out.includes('all spending $26.00 of $40')]).toEqual([0, true]);
    expect(logged(ctx, 'START')).toHaveLength(16);
  });

  test('a change to the skills or to the harness starts a new batch', () => {
    const ctx = setup();
    const hashes = [pipelineHash(ctx.repo), ...['skills/vivera/SKILL.md', ...HARNESS.map((f) => `scripts/${f}`)].map((f) => {
      fs.appendFileSync(path.join(ctx.repo, f), '// more\n');
      return pipelineHash(ctx.repo);
    })];
    expect(new Set(hashes).size).toBe(6);
  });

  test('a login that ends within two hours, or does not say when, refuses the start', async () => {
    const ctx = setup();
    const login = (minutes) => put(path.join(ctx.dir, 'config/.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'hush', expiresAt: Date.now() + minutes * 60_000 } }));
    for (const [minutes, left] of [[119.5, 119], [-5, 0]]) {
      login(minutes);
      const r = await run(ctx);
      expect([r.code, r.out]).toEqual([2, `refused: the Claude login has ${left} minutes left and a round needs 120; renew it and start again`]);
    }
    fs.rmSync(path.join(ctx.dir, 'config/.credentials.json'));
    const gone = await run(ctx);
    expect([gone.code, gone.out.includes('does not say when')]).toEqual([2, true]);
    expect(logged(ctx, 'START')).toEqual([]);
    login(125);
    expect((await run(ctx)).code).toBe(0);
  });

  test('a round that could pass the total cap does not start', async () => {
    // Eight sessions at $2 can cost 16.
    const ctx = setup();
    const r = await run(ctx, flags({ total: 15 }));
    expect([r.code, r.out.includes('could pass the total cap of $15')]).toEqual([3, true]);
    expect(logged(ctx, 'START')).toEqual([]);
  });

  test('a start with a missing or wrong flag, or an unknown or broken scenario, is refused', async () => {
    const ctx = setup();
    const broken = path.join(ctx.repo, 'evals/parallel/twice');
    fs.cpSync(path.join(ctx.repo, 'evals/parallel/tiny'), broken, { recursive: true });
    put(path.join(broken, 'scenario.json'), JSON.stringify({ ...SCENARIO, id: 'twice', keep: ['a works'] }));
    for (const argv of [[], flags().slice(2), flags().slice(0, -2), flags({ rounds: 0 }), flags({ total: 'x' }), flags({ scenario: 'gone' }), flags({ scenario: '../tiny' }), flags({ scenario: 'twice' })]) {
      expect({ argv, code: (await run(ctx, argv)).code }).toEqual({ argv, code: 2 });
    }
    ctx.env.EVAL_BWRAP = '/nonexistent/bwrap';
    expect((await run(ctx)).code).toBe(2);
    expect(logged(ctx, 'START')).toEqual([]);
  });

  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    test(`${signal} removes the login of all three sessions, frees the lock and counts the round as spent`, async () => {
      const wait = Object.fromEntries(['a', 'b', 'c'].map((k) => [k, `echo $$ > "$dir/pid-${k}"; exec sleep 25\n`]));
      const ctx = setup(wait);
      const argv = flags({ total: 20 });
      put(path.join(ctx.dir, 'driver.mjs'), `import { main } from ${JSON.stringify(path.join(import.meta.dirname, 'parallel-run.mjs'))};\nprocess.exitCode = await main(${JSON.stringify(argv)}, { root: ${JSON.stringify(ctx.repo)} });\n`);
      const child = spawn(process.execPath, [path.join(ctx.dir, 'driver.mjs')], { env: ctx.env, stdio: 'ignore' });
      const ended = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
      const pids = () => ['a', 'b', 'c'].map((k) => path.join(ctx.dir, `pid-${k}`)).filter((f) => fs.existsSync(f)).map((f) => Number(fs.readFileSync(f, 'utf8'))).filter(Boolean);
      for (let i = 0; i < 300 && pids().length < 3; i++) await Bun.sleep(50);
      const logins = logged(ctx, 'CRED').map((l) => path.join(l.split(' ')[1], '.credentials.json'));
      expect(logins.map((f) => fs.existsSync(f))).toEqual([true, true, true]);
      expect((await run(ctx, argv)).out).toContain('another parallel run');
      child.kill(signal);
      expect(await ended).toBe(130);
      // The real bwrap dies with the harness; the fake one does not.
      for (const pid of pids()) process.kill(pid, 'SIGKILL');
      expect(logins.map((f) => fs.existsSync(f))).toEqual([false, false, false]);
      // 8 lost + 16 for a round pass 20.
      const again = await run(ctx, argv);
      expect([again.code, again.out.includes('all spending $8.00 of $20')]).toEqual([3, true]);
    });
  }
});
