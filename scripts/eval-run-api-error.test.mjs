// scripts/eval-run-api-error.test.mjs
//
// A claude run or judge call that dies on a login or API error measured nothing, so
// eval-run stops with exit 3 and writes no report that could pass for a baseline.

import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { cleanupDirs, cwdOf, run, setup, stubLog } from './lib/eval-run-test-helpers.mjs';

afterEach(cleanupDirs);

const LOGIN = 'Failed to authenticate: OAuth session expired and could not be refreshed';
const DEAD = { type: 'result', subtype: 'success', is_error: true, terminal_reason: 'api_error', total_cost_usd: 0, result: LOGIN };
const ANY = [{ type: 'final_matches', pattern: '.' }];
const one = (id, prompt, extra = {}) => ({ id, prompt, assertions: ANY, ...extra });
const ended = (result, extra = {}) => ({ type: 'result', subtype: 'success', is_error: false, terminal_reason: 'completed', num_turns: 1, total_cost_usd: 0.25, result, ...extra });
const JUDGE = [{ type: 'judge', rubric: 'Fail a cold reply.', model: 'claude-test' }];

// Streams are named by the scenario prompt; a judge call prints judge.json instead.
function harness(scenarios, { streams = {}, judge } = {}) {
  const ctx = setup(scenarios);
  for (const [name, events] of Object.entries({ dead: [DEAD], good: [ended('Done.')], ...streams })) {
    fs.writeFileSync(path.join(ctx.root, 'streams', name + '.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n');
  }
  if (judge) {
    fs.writeFileSync(path.join(ctx.root, 'judge.json'), JSON.stringify(judge));
    const wrapper = path.join(ctx.root, 'claude-judge-stub.sh');
    fs.writeFileSync(wrapper, '#!/bin/sh\ncase "$*" in *"--output-format json"*) cat "' + ctx.root + '/judge.json"; exit 1 ;; esac\nexec "' + ctx.stub + '" "$@"\n', { mode: 0o755 });
    ctx.stub = wrapper;
  }
  const out = path.join(ctx.root, 'out', 'o.json');
  return { ctx, out, go: (...args) => run(ctx, '--out', out, ...args) };
}

const runs = (ctx) => stubLog(ctx).split('\n').filter((l) => l === 'RUN').length;
const records = (out) => JSON.parse(fs.readFileSync(out, 'utf8')).scenarios;

describe('eval-run stops on a login or API error', () => {
  test('exits 3, starts nothing more, writes no report and says where it stopped', () => {
    const h = harness([one('a', 'good'), one('b', 'dead'), one('c', 'good')]);
    const r = h.go('--repeat', '3', '--no-early-stop');
    expect(r.code).toBe(3);
    // Three attempts of a, one of b, none of c.
    expect(runs(h.ctx)).toBe(4);
    expect(fs.existsSync(h.out)).toBe(false);
    expect(r.err).toContain('stopped at scenario b: ' + LOGIN);
    expect(r.err).toContain('1 of 3 scenarios finished, $0.75 spent');
    expect(r.err).toContain('no report written to ' + h.out);
  });

  test('a later turn is not sent, and the money of the earlier turn is counted', () => {
    const turns = ['good', 'dead', 'good'].map((prompt) => ({ prompt }));
    const h = harness([{ id: 'multi', turns, assertions: ANY }]);
    const r = h.go();
    expect([r.code, runs(h.ctx), fs.existsSync(h.out)]).toEqual([3, 2, false]);
    expect(r.err).toContain('0 of 1 scenarios finished, $0.25 spent');
  });

  test('the run dir is still removed', () => {
    const h = harness([one('a', 'dead')]);
    expect(h.go().code).toBe(3);
    expect(cwdOf(h.ctx)).toContain(h.ctx.tmpRoot);
    expect(fs.readdirSync(h.ctx.tmpRoot)).toEqual([]);
  });

  test('--keep keeps the stream of the dead run but not the credential copy', () => {
    const h = harness([one('a', 'dead')]);
    const cfg = path.join(h.ctx.root, 'host-config');
    fs.mkdirSync(cfg);
    fs.writeFileSync(path.join(cfg, '.credentials.json'), 'fake-credentials');
    const bwrap = path.join(h.ctx.root, 'bwrap');
    fs.writeFileSync(bwrap, '#!/bin/sh\nwhile [ "$1" != "--" ]; do shift; done\nshift\nexec "$@"\n', { mode: 0o755 });
    h.ctx.sandbox = true;
    h.ctx.env = { EVAL_BWRAP: bwrap, CLAUDE_CONFIG_DIR: cfg };
    expect(h.go('--keep').code).toBe(3);
    const runDir = path.dirname(path.dirname(cwdOf(h.ctx)));
    expect(fs.readFileSync(path.join(runDir, 'a.stream.jsonl'), 'utf8')).toContain(LOGIN);
    expect(fs.existsSync(path.join(runDir, 'claude-config'))).toBe(true);
    expect(fs.existsSync(path.join(runDir, 'claude-config', '.credentials.json'))).toBe(false);
  });

  test('a judge that cannot log in stops the run the same way', () => {
    const h = harness([one('a', 'good', { assertions: JUDGE }), one('b', 'good')], { judge: DEAD });
    const r = h.go();
    expect([r.code, runs(h.ctx), fs.existsSync(h.out)]).toEqual([3, 1, false]);
    expect(r.err).toContain('stopped at scenario a: judge call: ' + LOGIN);
    expect(r.err).toContain('0 of 2 scenarios finished, $0.25 spent');
  });
});

describe('eval-run does not stop', () => {
  test('when the agent only quotes the login error and ends normally', () => {
    const quoted = [
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'cat login.log' } }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: LOGIN }] } },
      ended(LOGIN),
    ];
    const h = harness([one('a', 'quoted'), one('b', 'good')], { streams: { quoted } });
    expect([h.go().code, runs(h.ctx)]).toEqual([0, 2]);
    expect(records(h.out).map((s) => s.pass)).toEqual([true, true]);
  });

  test('when a run ends on its own limit', () => {
    const limit = [ended(undefined, { subtype: 'error_max_turns', is_error: true, terminal_reason: 'max_turns' })];
    const h = harness([one('a', 'limit'), one('b', 'good')], { streams: { limit } });
    expect([h.go().code, runs(h.ctx)]).toEqual([1, 2]);
    expect(records(h.out).map((s) => s.pass)).toEqual([false, true]);
  });

  test('when the judge call fails for another reason', () => {
    const judge = { type: 'result', subtype: 'error_max_budget_usd', is_error: true, total_cost_usd: 0.05 };
    const h = harness([one('a', 'good', { assertions: JUDGE }), one('b', 'good')], { judge });
    expect([h.go().code, runs(h.ctx)]).toEqual([1, 2]);
    expect(records(h.out)[0].results[0].detail).toContain('call failed: no result text');
  });

  test('--rescore --judge records a login failure as a failed call, as before', () => {
    const h = harness([one('a', 'good', { assertions: JUDGE })], { judge: ended('{"pass": true, "reason": "ok"}') });
    expect(h.go().code).toBe(0);
    const { runId } = JSON.parse(fs.readFileSync(h.out, 'utf8'));
    fs.rmSync(path.join(path.dirname(h.out), 'streams', runId, 'a.replay.json.judge.json'));
    fs.writeFileSync(path.join(h.ctx.root, 'judge.json'), JSON.stringify(DEAD));
    const r = run(h.ctx, '--rescore', h.out, '--judge');
    expect(r.code).toBe(1);
    expect(r.err).toContain('judge failed for a (a.replay.json): no result text');
    expect(r.out).toContain('1 flip(s) over 1 record(s)');
  });
});
