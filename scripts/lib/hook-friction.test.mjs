import { describe, expect, test } from 'bun:test';
import { createHookFriction, mergeHookFriction } from './hook-friction.mjs';

const BUN = '"/home/u/.bun/bin/bun"';
const NUDGE = '"/home/u/vivera/scripts/hooks/graphify-search-nudge.mjs"';
const RM = '"/usr/bin/python3" "/x/rm-tmp-guard.py"';

const toolUse = (id, name, input, msgId = 'm-' + id) => ({ type: 'assistant', message: { id: msgId, content: [{ type: 'tool_use', id, name, input }] } });
const virtualUse = (id, name, input) => ({ type: 'assistant', message: { id: 'v-' + id, model: '<synthetic>', content: [{ type: 'tool_use', id, name, input }] } });
const result = (id, content, isError = true) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: isError, content }] } });
const directText = (list) => 'PreToolUse:Bash hook error: [' + list + ']: Blocked by the hook SECRET-123';
const deniedText = (list) => 'Permission denied for Bash: PreToolUse:Bash hook error: [' + list + ']: refused SECRET-123';
const stop = (text) => ({ type: 'user', message: { content: text } });

const run = (records) => {
  const r = createHookFriction();
  for (const rec of records) r.push(rec);
  return r.result();
};
const grep = { command: 'rg -n SECRET-123 scripts' };

describe('hook block', () => {
  test('a direct Bash hook block counts one block for the hook named by its script', () => {
    const r = run([toolUse('t1', 'Bash', grep), result('t1', directText(BUN + ' ' + NUDGE))]);
    expect(r.hookBlocks['graphify-search-nudge'].blocks).toBe(1);
  });

  test('a REPL virtual-row block with string content counts', () => {
    const r = run([virtualUse('repl_1', 'Bash', { command: 'rm /x' }), result('repl_1', deniedText(RM))]);
    expect(r.hookBlocks['rm-tmp-guard'].blocks).toBe(1);
  });

  test('a block whose content is an array of text blocks counts', () => {
    const r = run([toolUse('t1', 'Bash', grep), result('t1', [{ type: 'text', text: directText(BUN + ' ' + NUDGE) }])]);
    expect(r.hookBlocks['graphify-search-nudge'].blocks).toBe(1);
  });

  test('a tool result that is not an error is not a hook block', () => {
    const r = run([toolUse('t1', 'Bash', grep), result('t1', directText(BUN + ' ' + NUDGE), false)]);
    expect(Object.keys(r.hookBlocks)).toEqual([]);
  });

  test('a refusal only inside a REPL result or a poll envelope is not counted', () => {
    const refused = '<refused>Tool calls that were refused: Bash ' + deniedText(RM) + '</refused>';
    const r = run([
      toolUse('r1', 'REPL', { code: 'await $' }),
      result('r1', [{ type: 'text', text: refused }]),
      { type: 'attachment', attachment: { type: 'poll_events', envelopes: [{ text: deniedText(RM) }] } },
    ]);
    expect(Object.keys(r.hookBlocks)).toEqual([]);
  });

  test('an odd hook path gives unknown-hook', () => {
    const r = run([toolUse('t1', 'Bash', grep), result('t1', directText(BUN + ' "/x/' + 'a'.repeat(70) + '.sh"')), toolUse('t2', 'Bash', grep), result('t2', directText('"/x/no-script-here"'))]);
    expect(Object.entries(r.hookBlocks)).toEqual([['unknown-hook', { blocks: 2, sameCallAgain: 1 }]]);
  });

  test('the hook is named by the first script in the list, not a later script argument', () => {
    const r = run([toolUse('t1', 'Bash', grep), result('t1', directText('"bun" "/h/real-hook.mjs" "/data/x.py"'))]);
    expect(Object.keys(r.hookBlocks)).toEqual(['real-hook']);
  });

  test('a hook named __proto__ or toString is counted exactly', () => {
    const r = run([
      toolUse('t1', 'Bash', { command: 'a' }), result('t1', directText('"/x/__proto__.py"')),
      toolUse('t2', 'Bash', { command: 'b' }), result('t2', directText('"/x/toString.mjs"')),
      toolUse('t3', 'Bash', { command: 'c' }), result('t3', directText('"/x/__proto__.py"')),
    ]);
    expect(Object.entries(r.hookBlocks)).toEqual([['__proto__', { blocks: 2, sameCallAgain: 0 }], ['toString', { blocks: 1, sameCallAgain: 0 }]]);
  });
});

describe('same call again', () => {
  test('a later identical call is counted once per block, with repeated message lines deduped', () => {
    const again = toolUse('t2', 'Bash', grep, 'm2');
    const r = run([toolUse('t1', 'Bash', grep), result('t1', deniedText(RM)), again, again, toolUse('t3', 'Bash', grep)]);
    expect(r.hookBlocks['rm-tmp-guard']).toEqual({ blocks: 1, sameCallAgain: 1 });
  });

  test('a later call with a changed input or tool name is not counted', () => {
    const r = run([toolUse('t1', 'Bash', grep), result('t1', deniedText(RM)), toolUse('t2', 'Bash', { command: 'rg -n other scripts' }), toolUse('t3', 'Monitor', grep)]);
    expect(r.hookBlocks['rm-tmp-guard']).toEqual({ blocks: 1, sameCallAgain: 0 });
  });

  test('a block whose call is unknown counts as a block only', () => {
    const r = run([result('gone', deniedText(RM)), toolUse('t2', 'Bash', grep)]);
    expect(r.hookBlocks['rm-tmp-guard']).toEqual({ blocks: 1, sameCallAgain: 0 });
  });
});

describe('graph query after', () => {
  test('a later graphify query or query_graph call counts once per graphify block', () => {
    const r = run([
      toolUse('t1', 'Bash', grep), result('t1', directText(BUN + ' ' + NUDGE)),
      toolUse('t2', 'Bash', { command: 'graphify query "where is X"' }),
      toolUse('t3', 'mcp__graphify__query_graph', { question: 'x' }),
    ]);
    expect(r.hookBlocks['graphify-search-nudge']).toEqual({ blocks: 1, sameCallAgain: 0, graphQueryAfter: 1 });
  });

  test('a graph query is not reported for other hooks', () => {
    const r = run([toolUse('t1', 'Bash', grep), result('t1', deniedText(RM)), toolUse('t2', 'Bash', { command: 'graphify explain X' })]);
    expect(r.hookBlocks['rm-tmp-guard']).toEqual({ blocks: 1, sameCallAgain: 0 });
  });
});

describe('Stop-hook bounce', () => {
  test('progress meter, exit code, and other kinds are counted', () => {
    const r = run([
      stop('Stop hook feedback:\nThe progress meter is stale SECRET-123'),
      stop('Stop hook feedback:\nCite the exit code of each check'),
      stop('Stop hook feedback:\nsomething else'),
      stop('Stop hook feedback: Exit code missing'),
      stop('not a Stop hook feedback: progress meter'),
    ]);
    expect(Object.entries(r.stopHookBounces)).toEqual([
      ['require-progress-meter', { bounces: 1 }],
      ['require-exit-code', { bounces: 2 }],
      ['other', { bounces: 1 }],
    ]);
  });
});

describe('Stop-hook bounce in array content', () => {
  test('a Stop-hook bounce whose content is an array of text blocks counts', () => {
    const r = run([{ type: 'user', message: { content: [{ type: 'text', text: 'Stop hook feedback:' }, { type: 'text', text: 'the progress meter' }] } }]);
    expect(Object.entries(r.stopHookBounces)).toEqual([['require-progress-meter', { bounces: 1 }]]);
  });
});

describe('merge', () => {
  test('a follow-up that only a later copy of a hook block has is counted once on the kept block', () => {
    const a = [toolUse('t1', 'Bash', grep), result('t1', directText(BUN + ' ' + NUDGE))];
    const c = [...a, toolUse('t2', 'Bash', grep), toolUse('t3', 'Bash', { command: 'graphify query "x"' })];
    const m = mergeHookFriction([run(a), run(c), run(c)]);
    expect(m.hookBlocks['graphify-search-nudge']).toEqual({ blocks: 1, sameCallAgain: 1, graphQueryAfter: 1, agents: 1 });
  });

  test('a hook block or Stop-hook bounce copied into a later transcript is counted once', () => {
    const a = [toolUse('t1', 'Bash', grep), result('t1', deniedText(RM)), { ...stop('Stop hook feedback: exit code'), uuid: 'u1' }];
    const m = mergeHookFriction([run(a), run([...a, toolUse('t9', 'Bash', { command: 'ls' })])]);
    expect(m.hookBlocks['rm-tmp-guard']).toEqual({ blocks: 1, sameCallAgain: 0, agents: 1 });
    expect(m.stopHookBounces['require-exit-code']).toEqual({ bounces: 1, agents: 1 });
  });

  test('results that carry no event ids are summed, never deduped', () => {
    const bare = { hookBlocks: { x: { blocks: 1, sameCallAgain: 0 } }, stopHookBounces: { other: { bounces: 1 } } };
    const m = mergeHookFriction([bare, bare]);
    expect(m.hookBlocks.x).toEqual({ blocks: 2, sameCallAgain: 0, agents: 2 });
    expect(m.stopHookBounces.other).toEqual({ bounces: 2, agents: 2 });
  });

  test('merge sums counts and counts agents with at least one block or bounce', () => {
    const a = run([toolUse('t1', 'Bash', grep), result('t1', directText(BUN + ' ' + NUDGE)), toolUse('t2', 'Bash', grep), stop('Stop hook feedback: exit code')]);
    const b = run([toolUse('b1', 'Bash', grep), result('b1', directText(BUN + ' ' + NUDGE)), toolUse('b2', 'Bash', { command: 'graphify path A B' }), result('x', deniedText(RM))]);
    const c = run([stop('Stop hook feedback: exit code')]);
    const m = mergeHookFriction([a, b, c, run([])]);
    expect(m.hookBlocks['graphify-search-nudge']).toEqual({ blocks: 2, sameCallAgain: 1, graphQueryAfter: 1, agents: 2 });
    expect(m.hookBlocks['rm-tmp-guard']).toEqual({ blocks: 1, sameCallAgain: 0, agents: 1 });
    expect(m.stopHookBounces['require-exit-code']).toEqual({ bounces: 2, agents: 2 });
  });
});

describe('counts only', () => {
  test('no text from the records appears in the result or the merge', () => {
    const recs = [toolUse('t1', 'Bash', grep), result('t1', directText(BUN + ' ' + NUDGE)), toolUse('t2', 'Bash', grep), stop('Stop hook feedback: progress meter SECRET-123')];
    const r = run(recs);
    expect(r.hookBlocks['graphify-search-nudge'].blocks).toBe(1);
    expect(JSON.stringify(r)).not.toContain('SECRET-123');
    expect(JSON.stringify(mergeHookFriction([r]))).not.toContain('SECRET-123');
  });
});
