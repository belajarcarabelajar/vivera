// scripts/paired-run.test.mjs
//
// The paired test harness on a small repository with a fake claude and a fake bwrap: no network,
// no model and no real credential. The hidden tests of the two tasks do run, in a nested bun test.

import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { junitCases, missedTests } from './lib/paired-arm.mjs';
import { bootstrapInterval, pairedVerdict, spentUsd } from './lib/paired-report.mjs';
import { main } from './paired-run.mjs';

const roots = [];
afterEach(() => {
  for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true });
});

const RULES = 'evals/paired/RULES.json';
const HIDDEN = `import { describe, expect, test } from 'bun:test';
import { add } from '../add.mjs';
test('adds two numbers', () => { expect(add(2, 3)).toBe(5); });
describe('edge', () => { test('keeps "zero" & sign', () => { expect(add(1, 0)).toBe(1); }); });
`;

// $1 is -p and $2 the prompt. Only a project with the skill gets a correct add.mjs, so the arms differ.
const claudeStub = (dir) => `#!/bin/sh
{
  echo "PROMPT $(printf '%s' "$2" | head -n 1)"
  echo "ARGS $(shift 2; echo "$*")"
  echo "SEES $(ls -a | tr '\\n' ' ')"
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
echo '{"type":"system","subtype":"init","model":"m-1","slash_commands":'"$commands"'}'
echo '{"type":"result","subtype":"success","num_turns":3,"total_cost_usd":1.5,"result":"done"}'
`;
const bwrapStub = (dir) => `#!/bin/sh
echo "BWRAP $*" >> "${dir}/bwrap.log"
echo "LOGIN $([ -e ../claude-config/.credentials.json ] && echo here || echo gone)" >> "${dir}/bwrap.log"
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
const resultsFile = (ctx) => {
  const dir = path.join(ctx.repo, 'docs/code-plan/evals/paired');
  return path.join(dir, fs.readdirSync(dir)[0], 'results.jsonl');
};

async function expectRefused(ctx, why) {
  const r = await paired(ctx);
  expect(r.code).toBe(2);
  expect(r.out).toContain(why);
  expect(logged(ctx, 'PROMPT')).toEqual([]);
}

describe('the rules file', () => {
  test('--lock writes the model, the caps, the analysis and one hash per task', async () => {
    const ctx = setupRepo();
    expect((await lock(ctx)).code).toBe(0);
    const { tasks, ...rules } = JSON.parse(fs.readFileSync(path.join(ctx.repo, RULES), 'utf8'));
    expect(rules).toEqual({ model: 'm-1', repeats: 1, arms: ['plain', 'vivera'], per_run_usd: 6, total_usd: 230, primary: 'solved', bootstrap_seed: 20270102, bootstrap_rounds: 20000 });
    expect(Object.keys(tasks)).toEqual(['alpha', 'beta']);
    for (const sha of Object.values(tasks)) expect(sha).toMatch(/^[0-9a-f]{64}$/);
  });

  test('a run is refused while the rules are absent', () => expectRefused(setupRepo(), 'RULES.json is absent'));

  test('a run is refused while the rules are not committed', async () => {
    const ctx = setupRepo();
    await lock(ctx);
    await expectRefused(ctx, 'is not committed');
  });

  test('a run is refused when the committed rules were edited', async () => {
    const ctx = await locked();
    const file = path.join(ctx.repo, RULES);
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"repeats": 1', '"repeats": 2'));
    await expectRefused(ctx, 'changed since its commit');
  });

  for (const rel of ['task.json', 'start/new.mjs', 'hidden/add.test.mjs']) {
    test(`a run is refused when ${rel} of a task changed after the lock, even when committed`, async () => {
      const ctx = await locked();
      fs.appendFileSync(path.join(ctx.repo, 'evals/paired/beta', rel), '\n');
      commit(ctx.repo);
      await expectRefused(ctx, 'task beta changed');
    });
  }

  test('a run is refused when results from other rules exist', async () => {
    const ctx = await locked();
    put(path.join(ctx.repo, 'docs/code-plan/evals/paired/0123456789abcdef/results.jsonl'), '{}\n');
    await expectRefused(ctx, 'results from other rules');
  });

  test('a run is refused without bwrap, which hides the tests from the run', async () => {
    const ctx = await locked();
    ctx.env.EVAL_BWRAP = '/nonexistent/bwrap';
    await expectRefused(ctx, 'bwrap not found');
  });

  test('a lock flag without --lock and an unknown flag are refused', async () => {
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
  test('both arms get the same command; only the vivera arm gets the prefix and the skills', async () => {
    const ctx = await locked();
    expect((await paired(ctx)).code).toBe(0);
    expect(logged(ctx, 'PROMPT')).toEqual(['fix add in alpha', '/vivera fix add in alpha', '/vivera fix add in beta', 'fix add in beta']);
    expect(new Set(logged(ctx, 'ARGS')).size).toBe(1);
    expect(logged(ctx, 'ARGS')[0]).toContain('--model m-1 --max-budget-usd 6.00');
    expect(logged(ctx, 'SEES').map((l) => l.includes('.claude'))).toEqual([false, true, true, false]);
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
      'mean difference per task (vivera minus plain): +1.00, 95% interval +1.00 to +1.00 (bootstrap over 2 tasks, seed 20270102, 20000 rounds)',
      'cost: plain $3.00, vivera $3.00; all spending $6.00 of $230, with 0 void runs',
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
    expect(fs.readdirSync(path.join(ctx.dir, 'runs'))).toEqual([]);
    fs.rmSync(path.join(ctx.dir, 'api-down'));
    const again = await paired(ctx);
    expect(again.code).toBe(0);
    expect(again.out).toContain('with 1 void runs');
    expect(fs.readFileSync(resultsFile(ctx), 'utf8').match(/"kind":"scored"/g)).toHaveLength(4);
  });

  test('resuming with other skills is refused', async () => {
    const ctx = await locked('6', '2');
    await paired(ctx);
    fs.appendFileSync(path.join(ctx.repo, 'skills/vivera/SKILL.md'), 'new rule\n');
    const r = await paired(ctx);
    expect([r.code, r.out.includes('skills or agents changed')]).toEqual([2, true]);
  });
});

describe('the analysis', () => {
  test('spending counts an unknown cost and a run that never reported as the full cap', () => {
    const start = { kind: 'start' };
    expect(spentUsd([start, { kind: 'scored', cost: 1 }, start, { kind: 'scored', cost: null }, start], 6)).toBe(13);
  });

  test('the verdict names a direction only when the interval leaves out 0', () => {
    expect([[0.1, 0.5], [0, 0.5], [-0.2, 0.3], [-0.5, 0], [-0.5, -0.1]].map(([low, high]) => pairedVerdict({ low, high })))
      .toEqual(['positive', 'undecided', 'undecided', 'undecided', 'negative']);
  });

  test('the interval is reproducible from its seed and spans 0 for tasks that disagree', () => {
    const diffs = [1, -1, 1, -1, 1, -1];
    const ci = bootstrapInterval(diffs, { seed: 1, rounds: 2000 });
    expect(bootstrapInterval(diffs, { seed: 1, rounds: 2000 })).toEqual(ci);
    expect(ci.low).toBeLessThan(0);
    expect(ci.high).toBeGreaterThan(0);
  });

  test('a skipped, failed or absent hidden test counts as missed', () => {
    const cases = junitCases('<testcase name="ok" classname="a &gt; b" time="0" />\n<testcase name="bad" classname="" time="0">\n<failure type="AssertionError" />\n</testcase>\n<testcase name="off" classname="" time="0">\n<skipped />\n</testcase>');
    expect(missedTests(cases, ['ok', 'a > b > ok', 'bad', 'off', 'gone'])).toEqual(['bad', 'off', 'gone']);
  });
});
