import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { advisorUsage, checkModelIds, initModel, pairingMismatch } from './eval-pairing.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, '..', 'eval-run.mjs');
const ADVISOR_STREAM = path.join(HERE, '..', '..', 'evals', 'fixtures', 'streams', 'advisor.jsonl');
const readStream = (file) => fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

// The shape seen on Claude Code 2.1.319 (plan 2026-11-08-advisor-eval, T1): a server_tool_use block
// named advisor in an assistant message, and the advisor's model as its own modelUsage entry.
describe('advisorUsage', () => {
  test('counts one main-session advisor call and splits cost by model', () => {
    const events = readStream(ADVISOR_STREAM);
    const result = events.find((e) => e.type === 'result');
    expect(advisorUsage(events, result)).toEqual({
      advisor_calls: 1,
      advisor_subagents: 0,
      'cost_usd:claude-sonnet-5-5': 0.0336775,
      'cost_usd:claude-opus-5-5': 0.087584,
    });
  });

  // stream-json forwards only some subagent events, so a subagent's advisor call never shows as a
  // block; the hand-back the parent receives lists the tools the subagent used (seen on 2.1.319).
  const call = (id, name) => ({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id, name, input: {} }] } });
  const handBack = (id, tools) => ({
    type: 'user', parent_tool_use_id: null,
    message: { content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: `  <tools-used-before-summary>${tools}</tools-used-before-summary>\n  report` }] }] },
  });

  test('counts subagents whose hand-back lists the advisor, not advisor blocks of other tools', () => {
    const events = [
      call('toolu_a', 'Agent'), handBack('toolu_a', 'Bash, advisor'),
      call('toolu_b', 'Agent'), handBack('toolu_b', 'Read, Grep'),
      { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'server_tool_use', name: 'web_search', input: {} }] } },
    ];
    expect(advisorUsage(events, null)).toEqual({ advisor_calls: 0, advisor_subagents: 1 });
  });

  // A file or command output that prints the tag, or a SendMessage resume of the same subagent,
  // is not a new subagent: only results of an Agent call count (staid review F1, F2).
  test('ignores the tag in results of tools other than Agent', () => {
    const events = [
      call('toolu_r', 'Read'), handBack('toolu_r', 'advisor'),
      call('toolu_s', 'SendMessage'), handBack('toolu_s', 'Bash, advisor'),
    ];
    expect(advisorUsage(events, null)).toEqual({ advisor_calls: 0, advisor_subagents: 0 });
  });

  test('a run without the advisor records zero calls', () => {
    expect(advisorUsage([{ type: 'assistant', message: { content: [{ type: 'text', text: 'hi' }] } }], { modelUsage: {} })).toEqual({ advisor_calls: 0, advisor_subagents: 0 });
  });
});

describe('initModel', () => {
  test('reads the resolved model ID from the init event', () => {
    expect(initModel(readStream(ADVISOR_STREAM))).toBe('claude-sonnet-5-5');
  });

  test('is null when the stream has no init event', () => {
    expect(initModel([{ type: 'result' }])).toBeNull();
  });
});

describe('pairingMismatch', () => {
  const scenarios = [{ id: 'a' }, { id: 'b' }];

  // A baseline made without --model still records the model it ran on (model_id), so a run that
  // names that full ID compares with it; an alias never does, since aliases move between releases.
  test('a full model ID matches a baseline entry that recorded the same resolved ID', () => {
    const baseline = new Map([['a', { model: null, model_id: 'claude-opus-5-5', advisor: null }]]);
    expect(pairingMismatch(baseline, scenarios, { model: 'claude-opus-5-5', advisor: null })).toBeNull();
    expect(pairingMismatch(baseline, scenarios, { model: 'opus', advisor: null })).toContain('baseline default/none');
  });

  test('a baseline entry without the fields means the default model and no advisor', () => {
    const baseline = new Map([['a', { model: null, advisor: null }]]);
    expect(pairingMismatch(baseline, scenarios, { model: null, advisor: null })).toBeNull();
    expect(pairingMismatch(baseline, scenarios, { model: 'sonnet', advisor: 'opus' }))
      .toBe('baseline model/advisor differs for 1 scenario(s), first a: baseline default/none, this run sonnet/opus');
  });

  test('matching pairings compare', () => {
    const baseline = new Map([['a', { model: 'sonnet', advisor: 'opus' }], ['b', { model: 'sonnet', advisor: 'opus' }]]);
    expect(pairingMismatch(baseline, scenarios, { model: 'sonnet', advisor: 'opus' })).toBeNull();
  });
});

// The alias check passes for two default runs even when the default moved to another model between them.
describe('checkModelIds', () => {
  const scenarios = [{ id: 'a' }, { id: 'b' }];
  const ids = (a, b) => new Map([['a', { model: null, model_id: a }], ['b', { model: null, model_id: b }]]);

  test('the same model ID everywhere is neither refused nor warned about', () => {
    expect(checkModelIds(ids('m-1', 'm-1'), scenarios, 'm-1')).toEqual({ refuse: null, warn: null });
  });

  test('another model ID on any selected entry is refused with both IDs', () => {
    const { refuse } = checkModelIds(ids('m-2', 'm-1'), scenarios, 'm-2');
    expect(refuse).toContain('1 scenario(s), first b: baseline m-1, this run m-2');
    expect(checkModelIds(ids('m-2', 'm-1'), [{ id: 'a' }], 'm-2').refuse).toBeNull();
  });

  test('entries without a recorded model ID are named in one warning, not refused', () => {
    const { refuse, warn } = checkModelIds(ids(null, null), scenarios, 'm-1');
    expect(refuse).toBeNull();
    expect(warn).toContain('a, b');
  });
});

// CLI: a stub stands in for claude, logs its arguments, and prints the advisor stream.
const dirs = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function setup(scenario = {}) {
  const root = fs.mkdtempSync('/tmp/eval-pairing-');
  dirs.push(root);
  const scenDir = path.join(root, 'evals', 'scenarios');
  const fixDir = path.join(root, 'evals', 'fixtures', 'tiny');
  fs.mkdirSync(scenDir, { recursive: true });
  fs.mkdirSync(fixDir, { recursive: true });
  fs.writeFileSync(path.join(fixDir, 'a.txt'), 'a\n');
  fs.writeFileSync(path.join(scenDir, 'gate-a.json'), JSON.stringify({
    id: 'gate-a', behaviour: 'b', fixture: 'tiny', max_turns: 4, permission_mode: 'dontAsk', invoke: false, prompt: 'ask',
    assertions: [{ type: 'fixture_unchanged' }, { type: 'final_options', min: 2 }],
    ...scenario,
  }));
  const log = path.join(root, 'stub.log');
  const stub = path.join(root, 'claude-stub.sh');
  fs.writeFileSync(stub, `#!/bin/sh\nfor a in "$@"; do echo "ARG $a" >> "${log}"; done\ncat "${ADVISOR_STREAM}"\n`, { mode: 0o755 });
  return { root, scenDir, log, stub };
}

function run(ctx, ...args) {
  const env = { ...process.env, EVAL_CLAUDE_BIN: ctx.stub, EVAL_TMP_ROOT: path.join(ctx.root, 'runs') };
  const r = spawnSync(process.execPath, [SCRIPT, '--scenarios', ctx.scenDir, '--no-sandbox', '--repeat', '1', ...args], { encoding: 'utf8', env, timeout: 60_000 });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

const args = (ctx) => (fs.existsSync(ctx.log) ? fs.readFileSync(ctx.log, 'utf8') : '');

describe('eval-run --model and --advisor', () => {
  test('passes both flags to claude and records them with the advisor calls', () => {
    const ctx = setup();
    const out = path.join(ctx.root, 'out.json');
    const r = run(ctx, '--model', 'sonnet', '--advisor', 'opus', '--out', out);
    expect(r.code).toBe(0);
    expect(args(ctx)).toContain('ARG --model\nARG sonnet\n');
    expect(args(ctx)).toContain('ARG --advisor\nARG opus\n');
    const [s] = JSON.parse(fs.readFileSync(out, 'utf8')).scenarios;
    expect(s.model).toBe('sonnet');
    expect(s.model_id).toBe('claude-sonnet-5-5');
    expect(s.advisor).toBe('opus');
    expect(s.usage.advisor_calls).toBe(1);
    expect(s.usage['cost_usd:claude-opus-5-5']).toBeCloseTo(0.087584, 6);
    expect(r.out).toContain('advisor_calls=1');
  });

  test('without the flags claude gets neither and the record says null', () => {
    const ctx = setup();
    const out = path.join(ctx.root, 'out.json');
    expect(run(ctx, '--out', out).code).toBe(0);
    expect(args(ctx)).not.toContain('ARG --model');
    expect(args(ctx)).not.toContain('ARG --advisor');
    const [s] = JSON.parse(fs.readFileSync(out, 'utf8')).scenarios;
    expect(s.model).toBeNull();
    expect(s.advisor).toBeNull();
  });

  // runClaude adds the flags on every call today; a change that sent them only with the first
  // turn would leave a resumed turn on the default model (staid review F3).
  test('every turn of a multi-turn scenario gets both flags', () => {
    const ctx = setup({ prompt: undefined, assertions: [{ type: 'gate_count', max: 2 }], turns: [{ prompt: 'ask', assertions: [{ type: 'final_options', min: 2 }] }, { prompt: 'again', assertions: [{ type: 'final_options', min: 2 }] }] });
    expect(run(ctx, '--model', 'sonnet', '--advisor', 'opus', '--out', path.join(ctx.root, 'out.json')).code).toBe(0);
    expect(args(ctx).match(/^ARG --advisor$/gm)).toHaveLength(2);
    expect(args(ctx).match(/^ARG --model$/gm)).toHaveLength(2);
  });

  test('a flag without a value is a usage error', () => {
    const ctx = setup();
    const r = run(ctx, '--advisor');
    expect(r.code).toBe(2);
    expect(r.err).toContain('--advisor needs a value');
  });

  test('a baseline made with another pairing is refused before any run', () => {
    const ctx = setup();
    const base = path.join(ctx.root, 'base.json');
    fs.writeFileSync(base, JSON.stringify({ scenarios: [{ id: 'gate-a', invoke: false, pass: true }] }));
    const r = run(ctx, '--model', 'sonnet', '--baseline', base);
    expect(r.code).toBe(2);
    expect(r.err).toContain('baseline model/advisor differs');
    expect(args(ctx)).toBe('');
  });

  // The stub stream reports claude-sonnet-5-5.
  function withBaseline(modelIds) {
    const ctx = setup();
    const a = JSON.parse(fs.readFileSync(path.join(ctx.scenDir, 'gate-a.json'), 'utf8'));
    fs.writeFileSync(path.join(ctx.scenDir, 'gate-b.json'), JSON.stringify({ ...a, id: 'gate-b' }));
    const base = path.join(ctx.root, 'base.json');
    fs.writeFileSync(base, JSON.stringify({ scenarios: Object.entries(modelIds).map(([id, model_id]) => ({ id, invoke: false, pass: true, model_id })) }));
    const r = run(ctx, '--baseline', base, '--out', path.join(ctx.root, 'out.json'));
    return { ...r, runs: args(ctx).match(/^ARG -p$/gm)?.length };
  }

  test('a default run on another model than the baseline stops after the first attempt with exit 2', () => {
    const r = withBaseline({ 'gate-a': 'claude-sonnet-5-5', 'gate-b': 'claude-opus-5-5' });
    expect([r.code, r.runs]).toEqual([2, 1]);
    expect(r.err).toContain('baseline claude-opus-5-5, this run claude-sonnet-5-5');
  });

  test('a baseline entry without a model ID is compared, with one warning that names it', () => {
    const r = withBaseline({ 'gate-a': 'claude-sonnet-5-5', 'gate-b': undefined });
    expect([r.code, r.runs]).toEqual([0, 2]);
    expect(r.err.match(/no recorded model_id.*/g)).toEqual(['no recorded model_id, compared anyway: gate-b']);
  });
});
