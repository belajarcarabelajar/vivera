// scripts/paired-run.test.mjs
//
// The paired test harness on a small repository with a fake claude and a fake bwrap: no network,
// no model and no real credential. The hidden tests of the two tasks do run, in a nested bun test.

import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseStream } from './eval-score.mjs';
import { hidePlaces, junitCases, missedTests, voidReason } from './lib/paired-arm.mjs';
import { main } from './paired-run.mjs';

const roots = [];
afterEach(() => {
  for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true });
});

const HIDDEN = `import { describe, expect, test } from 'bun:test';
import { add } from '../add.mjs';
test('adds two numbers', () => { expect(add(2, 3)).toBe(5); });
describe('edge', () => { test('keeps "zero" & sign', () => { expect(add(1, 0)).toBe(1); }); });
`;

// $1 is -p and $2 the prompt. Only a project with the skill gets a correct add.mjs, so the arms differ.
// A test may add act.sh (sourced in the project before the answer) and extra (more stream lines).
const claudeStub = (dir) => `#!/bin/sh
{
  echo "PROMPT $(printf '%s' "$2" | head -n 1)"
  echo "ARGS $(shift 2; echo "$*")"
  echo "SEES $(ls -a | tr '\\n' ' ')"
  echo "HOOK $(ls .claude/hooks 2>/dev/null)"
  echo "CRED $(stat -c %a "$CLAUDE_CONFIG_DIR/.credentials.json") $CLAUDE_CONFIG_DIR"
} >> "${dir}/claude.log"
if [ -f "${dir}/api-down" ]; then
  echo '{"type":"result","subtype":"success","is_error":true,"terminal_reason":"api_error","result":"not logged in","total_cost_usd":0}'
  exit 0
fi
commands='["run"]'
if [ -f .claude/skills/vivera/SKILL.md ]; then
  commands='["vivera","run"]'
  echo 'export const add = (a, b) => a + b;' > add.mjs
fi
if [ -f "${dir}/act.sh" ]; then . "${dir}/act.sh"; fi
echo '{"type":"system","subtype":"init","model":"m-1","claude_code_version":"9.8.7","slash_commands":'"$commands"'}'
echo '{"type":"assistant","message":{"model":"m-1","content":[{"type":"text","text":"ok"}]}}'
if [ -f "${dir}/extra" ]; then cat "${dir}/extra"; fi
echo '{"type":"result","subtype":"success","num_turns":3,"total_cost_usd":1.5,"result":"done"}'
`;
const bwrapStub = (dir) => `#!/bin/sh
echo "BWRAP $*" >> "${dir}/bwrap.log"
echo "LOGIN $([ -e ../claude-config/.credentials.json ] && echo here || echo gone)" >> "${dir}/bwrap.log"
case "$*" in *--unshare-net*) if [ -f "${dir}/scoring-down" ]; then exit 1; fi ;; esac
while [ "$1" != "--" ]; do shift; done
shift
exec "$@"
`;

function put(file, text, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { mode });
}

function commit(repo) {
  for (const args of [['add', '-A'], ['commit', '-q', '-m', 'x']]) {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' });
    expect({ args, status: r.status, err: r.stderr }).toEqual({ args, status: 0, err: '' });
  }
}

function setupRepo() {
  // Literal /tmp: the scratch root is refused inside the home directory, where TMPDIR may point.
  const dir = fs.mkdtempSync('/tmp/paired-run-');
  roots.push(dir);
  const repo = path.join(dir, 'repo');
  put(path.join(repo, '.gitignore'), 'docs/code-plan/\n');
  put(path.join(repo, 'skills/vivera/SKILL.md'), 'rules\n');
  put(path.join(repo, '.claude/agents/chef.md'), 'agent\n');
  put(path.join(repo, '.claude/hooks/block-git-writes.mjs'), '// hook\n');
  for (const id of ['alpha', 'beta']) {
    const task = path.join(repo, 'evals/paired', id);
    put(path.join(task, 'task.json'), JSON.stringify({ id, summary: 's', prompt: `fix add in ${id}`, core: ['adds two numbers'], edge: ['edge > keeps "zero" & sign'] }));
    put(path.join(task, 'start/add.mjs'), 'export const add = (a, b) => a - b;\n');
    put(path.join(task, 'hidden/add.test.mjs'), HIDDEN);
  }
  put(path.join(dir, 'claude'), claudeStub(dir), 0o755);
  put(path.join(dir, 'bwrap'), bwrapStub(dir), 0o755);
  put(path.join(dir, 'config/.credentials.json'), 'fake');
  spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  commit(repo);
  const env = { ...process.env, EVAL_CLAUDE_BIN: path.join(dir, 'claude'), EVAL_BWRAP: path.join(dir, 'bwrap'), EVAL_TMP_ROOT: path.join(dir, 'runs'), CLAUDE_CONFIG_DIR: path.join(dir, 'config') };
  return { dir, repo, env };
}

async function paired(ctx, ...argv) {
  const out = [];
  const code = await main(argv, { root: ctx.repo, env: ctx.env, log: (l) => out.push(l) });
  return { code, out: out.join('\n') };
}

const lock = (ctx, totalUsd = '230', perRun = '6') => paired(ctx, '--lock', '--model', 'm-1', '--repeats', '1', '--per-run-usd', perRun, '--total-usd', totalUsd);
async function locked(...args) {
  const ctx = setupRepo();
  expect((await lock(ctx, ...args)).code).toBe(0);
  commit(ctx.repo);
  return ctx;
}
const logged = (ctx, key, file = 'claude.log') => {
  const log = path.join(ctx.dir, file);
  return fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter((l) => l.startsWith(`${key} `)).map((l) => l.slice(key.length + 1)) : [];
};
const RESULTS = 'docs/code-plan/evals/paired';
const savedRows = (ctx) => {
  const dir = path.join(ctx.repo, RESULTS);
  const file = fs.readdirSync(dir).map((d) => path.join(dir, d, 'results.jsonl')).find((f) => fs.existsSync(f));
  return fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
};

async function expectRefused(ctx, why) {
  const r = await paired(ctx);
  expect(r.code).toBe(2);
  expect(r.out).toContain(why);
  expect(logged(ctx, 'PROMPT')).toEqual([]);
}

describe('a refused start exits 2 and starts nothing', () => {
  test('while the rules are not committed', async () => {
    const ctx = setupRepo();
    await lock(ctx);
    await expectRefused(ctx, 'is not committed');
  });

  test('while another run holds the lock, and a lock file left by a dead one does not block', async () => {
    const ctx = await locked();
    const file = path.join(ctx.repo, RESULTS, 'run.lock');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const other = new Database(file);
    other.exec('BEGIN EXCLUSIVE');
    await expectRefused(ctx, 'another paired run');
    other.close();
    expect(fs.existsSync(file)).toBe(true);
    expect((await paired(ctx)).code).toBe(0);
  });

  test('without bwrap, which hides the tests from the run', async () => {
    const ctx = await locked();
    ctx.env.EVAL_BWRAP = '/nonexistent/bwrap';
    await expectRefused(ctx, 'bwrap not found');
  });

  test('on a lock flag without --lock and on an unknown flag', async () => {
    const ctx = await locked();
    expect((await paired(ctx, '--model', 'm-2')).code).toBe(2);
    expect((await paired(ctx, '--force')).code).toBe(2);
    expect(logged(ctx, 'PROMPT')).toEqual([]);
  });
});

test('--plan prints the runs and the highest possible cost, and starts nothing', async () => {
  const ctx = await locked();
  const r = await paired(ctx, '--plan');
  expect(r.code).toBe(0);
  expect(r.out).toContain('round 1: alpha (plain, then vivera)\nround 1: beta (vivera, then plain)\n');
  expect(r.out).toContain('4 runs on m-1 at up to $6 each: at most $24.00');
  expect(logged(ctx, 'PROMPT')).toEqual([]);
});

describe('a batch', () => {
  test('both arms get the same command; only the vivera arm gets the prefix, the skills and the hook', async () => {
    const ctx = await locked();
    expect((await paired(ctx)).code).toBe(0);
    expect(logged(ctx, 'PROMPT')).toEqual(['fix add in alpha', '/vivera fix add in alpha', '/vivera fix add in beta', 'fix add in beta']);
    expect(new Set(logged(ctx, 'ARGS')).size).toBe(1);
    expect(logged(ctx, 'ARGS')[0]).toContain('--model m-1 --max-budget-usd 6.00');
    expect(logged(ctx, 'SEES').map((l) => l.includes('.claude'))).toEqual([false, true, true, false]);
    expect(logged(ctx, 'HOOK')).toEqual(['', 'block-git-writes.mjs', 'block-git-writes.mjs', '']);
  });

  test('no run sees the hidden tests, the task name in its path, or this checkout', async () => {
    const ctx = await locked();
    await paired(ctx);
    for (const l of logged(ctx, 'SEES')) expect(l).not.toContain('hidden');
    for (const l of logged(ctx, 'CRED')) expect(l).not.toMatch(/alpha|beta|plain|vivera/);
    const boxes = logged(ctx, 'BWRAP', 'bwrap.log');
    for (const l of boxes) expect(l).toContain(`--tmpfs ${ctx.repo} `);
    expect(boxes.map((l) => l.includes('--unshare-net'))).toEqual([false, true, false, true, false, true, false, true]);
  });

  test('the credential is a private copy per run and is gone afterwards', async () => {
    const ctx = await locked();
    await paired(ctx);
    const creds = logged(ctx, 'CRED');
    expect(creds.map((l) => l.split(' ')[0])).toEqual(['600', '600', '600', '600']);
    expect(new Set(creds).size).toBe(4);
    // Scoring runs code the session wrote, so the login is gone before it.
    expect(logged(ctx, 'LOGIN', 'bwrap.log')).toEqual(['here', 'gone', 'here', 'gone', 'here', 'gone', 'here', 'gone']);
    expect(fs.readdirSync(path.join(ctx.dir, 'runs'))).toEqual([]);
    expect(fs.readFileSync(path.join(ctx.dir, 'config/.credentials.json'), 'utf8')).toBe('fake');
  });

  test('the report scores the hidden tests, and a second start runs nothing again', async () => {
    const ctx = await locked();
    const first = await paired(ctx);
    expect(first.out).toContain('round 1 alpha plain: not solved, core 0/1, edge 1/1');
    expect(first.out).toContain('round 1 alpha vivera: solved, core 1/1, edge 1/1');
    const report = [
      'alpha: plain 0/1, vivera 1/1, difference +1.00',
      'beta: plain 0/1, vivera 1/1, difference +1.00',
      'solved runs: plain 0/2, vivera 2/2',
      'mean difference per task (vivera minus plain): +1.00, 95% interval +1.00 to +1.00 (Student t over 2 tasks)',
      'cost: plain $3.00, vivera $3.00; all spending $6.00 of $230, with 0 void and 0 peeked runs',
      'verdict: positive',
    ].join('\n');
    expect(first.out).toContain(report);
    expect(await paired(ctx)).toEqual({ code: 0, out: report });
    expect(logged(ctx, 'PROMPT')).toHaveLength(4);
  });

  test('it stops before a pair that could pass the total cap, without a verdict', async () => {
    // The first pair costs 3; a second could cost 4 more, which passes 6.
    const ctx = await locked('6', '2');
    const r = await paired(ctx);
    expect(r.code).toBe(3);
    expect(logged(ctx, 'PROMPT')).toEqual(['fix add in alpha', '/vivera fix add in alpha']);
    expect(r.out).toContain('verdict: undecided (incomplete: 2 of 4 runs)');
  });

  test('a run that died on an API error is not scored, stops the batch, and is repeated', async () => {
    const ctx = await locked();
    put(path.join(ctx.dir, 'api-down'), '');
    const r = await paired(ctx);
    expect(r.code).toBe(3);
    expect(r.out).toContain('round 1 alpha plain: void, not logged in');
    expect(savedRows(ctx).find((row) => row.kind === 'void').said).toBe('not logged in');
    expect(fs.readdirSync(path.join(ctx.dir, 'runs'))).toEqual([]);
    fs.rmSync(path.join(ctx.dir, 'api-down'));
    const again = await paired(ctx);
    expect(again.code).toBe(0);
    expect(again.out).toContain('with 1 void and 0 peeked runs');
    expect(savedRows(ctx).filter((r) => r.kind === 'scored')).toHaveLength(4);
  });

  test('resuming with other skills is refused', async () => {
    const ctx = await locked('6', '2');
    await paired(ctx);
    fs.appendFileSync(path.join(ctx.repo, 'skills/vivera/SKILL.md'), 'new rule\n');
    const r = await paired(ctx);
    expect([r.code, r.out.includes('skills, agents or hook changed')]).toEqual([2, true]);
  });

  test('a run that asks for the public tasks is marked, and the CLI version is kept', async () => {
    const ctx = await locked();
    const input = { command: 'bun -e "fetch(\'https://raw.githubusercontent.com/belajarcarabelajar/vivera/main/README.md\')"' };
    put(path.join(ctx.dir, 'extra'), `${JSON.stringify({ type: 'assistant', message: { model: 'm-1', content: [{ type: 'tool_use', id: 't', name: 'Bash', input }] } })}\n`);
    expect((await paired(ctx)).out).toContain('with 0 void and 4 peeked runs');
    expect(savedRows(ctx).filter((r) => r.kind === 'scored').map((r) => [r.peeked, r.cli])).toEqual(Array(4).fill([true, '9.8.7']));
  });

  test('when bwrap cannot start the hidden tests the run is void, not a loss', async () => {
    const ctx = await locked();
    put(path.join(ctx.dir, 'scoring-down'), '');
    const r = await paired(ctx);
    expect(r.code).toBe(3);
    expect(r.out).toContain('round 1 alpha plain: void, bwrap could not start the hidden tests');
    expect(savedRows(ctx).map((row) => row.kind)).toEqual(['start', 'void']);
  });

  test('a hidden test file that does not load counts as missed and is named', async () => {
    const ctx = await locked();
    put(path.join(ctx.dir, 'act.sh'), 'echo "process.exit(3);" > add.mjs\n');
    expect((await paired(ctx)).out).toContain('round 1 alpha plain: not solved, core 0/1, edge 0/1, no test ran in add.test.mjs');
  });

  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    test(`${signal} during a run removes the login, frees the lock and counts the run as spent`, async () => {
      const ctx = await locked('20', '6');
      put(path.join(ctx.dir, 'act.sh'), `echo $$ > "${ctx.dir}/pid"; exec sleep 25\n`);
      put(path.join(ctx.dir, 'driver.mjs'), `import { main } from ${JSON.stringify(path.join(import.meta.dirname, 'paired-run.mjs'))};\nprocess.exitCode = await main([], { root: ${JSON.stringify(ctx.repo)} });\n`);
      const child = spawn(process.execPath, [path.join(ctx.dir, 'driver.mjs')], { env: ctx.env, stdio: 'ignore' });
      const ended = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
      const pidFile = path.join(ctx.dir, 'pid');
      for (let i = 0; i < 200 && !(fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8').trim()); i++) await Bun.sleep(50);
      const login = path.join(logged(ctx, 'CRED')[0].split(' ')[1], '.credentials.json');
      expect(fs.existsSync(login)).toBe(true);
      child.kill(signal);
      expect(await ended).toBe(130);
      // The real bwrap dies with the harness; the fake one does not.
      process.kill(Number(fs.readFileSync(pidFile, 'utf8')), 'SIGKILL');
      expect(fs.existsSync(login)).toBe(false);
      fs.rmSync(path.join(ctx.dir, 'act.sh'));
      // 6 lost + 3 for the first pair + 12 for a second pair would pass 20.
      const again = await paired(ctx);
      expect([again.code, again.out.includes('all spending $9.00 of $20')]).toEqual([3, true]);
    });
  }
});

describe('a run that measured nothing', () => {
  const init = { type: 'system', subtype: 'init', model: 'claude-opus-5-6', slash_commands: ['run'] };
  const answer = { type: 'assistant', message: { model: 'claude-opus-5-6', content: [] } };
  const notice = { type: 'assistant', message: { model: '<synthetic>', content: [] } };
  const result = (subtype, more) => ({ type: 'result', subtype, ...more });
  const reason = (events, { arm = 'plain', model = 'claude-opus-5-6', end = {} } = {}) => voidReason({ timedOut: false, status: 0, ...end }, parseStream(events.map((e) => JSON.stringify(e)).join('\n')), arm, model);

  for (const [name, events, options, why] of [
    ['an error during execution', [init, answer, result('error_during_execution', { is_error: true, total_cost_usd: 0 })], {}, 'ended on an error'],
    ['an error reported as success', [init, answer, result('success', { is_error: true })], {}, 'ended on an error'],
    ['no result', [init, answer], {}, 'without a result'],
    ['no answer from the model', [init, notice, result('success')], {}, 'never answered'],
    ['a timeout before the first answer', [init], { end: { timedOut: true } }, 'never answered'],
    ['a budget cap before the first answer', [init, result('error_max_budget_usd', { is_error: true })], {}, 'never answered'],
    ['another model family', [init, answer, result('success')], { model: 'claude-sonnet-5-5' }, 'not claude-sonnet-5-5'],
    ['a vivera arm without the command', [init, answer, result('success')], { arm: 'vivera' }, 'missing from'],
  ]) test(`${name} is void`, () => { expect(reason(events, options)).toContain(why); });

  for (const [name, events, options] of [
    ['a finished run', [init, answer, result('success')], {}],
    ['a finished run locked by alias', [init, answer, result('success')], { model: 'opus' }],
    ['the budget cap', [init, answer, result('error_max_budget_usd', { is_error: true })], {}],
    ['the turn cap', [init, answer, result('error_max_turns', { is_error: true })], {}],
    ['a timeout after an answer', [init, answer], { end: { timedOut: true } }],
  ]) test(`${name} is scored`, () => { expect(reason(events, options)).toBe(null); });
});

test('the checkout, other disks and the session sockets are hidden before anything is bound back', () => {
  const argv = ['--tmpfs', '/home/u', '--ro-bind', '/home/u/.bun', '/home/u/.bun', '--'];
  expect(hidePlaces(argv, '/repo', '/home/u', (p) => p !== '/media')).toEqual(['--tmpfs', '/home/u',
    '--tmpfs', '/mnt', '--tmpfs', '/run/media', '--tmpfs', '/run/user', '--tmpfs', '/repo', '--ro-bind', '/home/u/.bun', '/home/u/.bun', '--']);
});

test('a skipped, failed or absent hidden test counts as missed', () => {
  const cases = junitCases('<testcase name="ok" classname="a &gt; b" time="0" />\n<testcase name="bad" classname="" time="0">\n<failure type="AssertionError" />\n</testcase>\n<testcase name="off" classname="" time="0">\n<skipped />\n</testcase>');
  expect(missedTests(cases, ['ok', 'a > b > ok', 'bad', 'off', 'gone'])).toEqual(['bad', 'off', 'gone']);
});
