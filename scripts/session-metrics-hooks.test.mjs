import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'session-metrics.mjs');
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_CEILING_DIRECTORIES: os.tmpdir() };
const IN = '2026-12-02T10:00:00Z';
const OLD = '2026-11-01T10:00:00Z';
const SECRET = 'SECRET-123';

const dirs = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const writeJsonl = (file, lines) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
};
const use = (ts, id, name, input) => ({ type: 'assistant', timestamp: ts, message: { id: 'm-' + id, usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'tool_use', id, name, input }] } });
const hookText = (script) => 'Permission denied for Bash: PreToolUse:Bash hook error: ["/home/u/.bun/bin/bun" "/home/u/vivera/scripts/hooks/' + script + '"]: Blocked ' + SECRET;
const block = (ts, id, script) => ({ type: 'user', timestamp: ts, message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: true, content: hookText(script) }] } });
const bounce = (ts, why) => ({ type: 'user', timestamp: ts, message: { content: 'Stop hook feedback:\n' + why + ' ' + SECRET } });
const rmCall = { command: 'rm -rf /x/' + SECRET };
const grepCall = { command: 'rg -n ' + SECRET + ' scripts' };

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'session-metrics-hooks-'));
  dirs.push(root);
  const proj = path.join(root, 'projects');
  writeJsonl(path.join(proj, 'main.jsonl'), [
    use(IN, 't1', 'Bash', rmCall), block(IN, 't1', 'rm-tmp-guard.py'),
    use(IN, 't2', 'Bash', rmCall),
    use(IN, 't3', 'Bash', { command: 'rm /y' }), block(IN, 't3', 'rm-tmp-guard.py'),
    bounce(IN, 'Cite the exit code of each check.'),
  ]);
  const sub = path.join(proj, 'main', 'subagents', 'agent-a1.jsonl');
  writeJsonl(sub, [
    use(IN, 's1', 'Bash', grepCall), block(IN, 's1', 'graphify-search-nudge.mjs'),
    use(IN, 's2', 'Bash', { command: 'graphify query "where"' }),
    bounce(IN, 'The progress meter is stale.'),
  ]);
  fs.writeFileSync(sub.replace(/\.jsonl$/, '.meta.json'), JSON.stringify({ agentType: 'chef' }));
  writeJsonl(path.join(proj, 'old.jsonl'), [
    use(OLD, 'o1', 'Bash', grepCall), block(OLD, 'o1', 'graphify-search-nudge.mjs'),
    use(OLD, 'o2', 'Bash', grepCall), block(OLD, 'o2', 'old-only-guard.py'),
    bounce(OLD, 'something else'),
  ]);
  const run = (...extra) => spawnSync(process.execPath, [SCRIPT, '--repo', root, '--projects-dir', proj, '--registry', path.join(root, 'none.json'), '--since', '2026-12-01', ...extra], { cwd: root, env: ENV, encoding: 'utf8' });
  return run;
}

describe('hook block and Stop-hook bounce rows in session-metrics', () => {
  test('--json reports hook blocks per hook from in-window mains and subagents, most blocks first', () => {
    const j = fixture()('--json');
    expect(j.status).toBe(0);
    expect(Object.entries(JSON.parse(j.stdout).hookBlocks ?? {})).toEqual([
      ['rm-tmp-guard', { blocks: 2, sameCallAgain: 1, agents: 1 }],
      ['graphify-search-nudge', { blocks: 1, sameCallAgain: 0, graphQueryAfter: 1, agents: 1 }],
    ]);
  });

  test('--json reports Stop-hook bounces per kind, outside-window kinds left out', () => {
    const j = fixture()('--json');
    expect(Object.entries(JSON.parse(j.stdout).stopHookBounces ?? {})).toEqual([
      ['require-exit-code', { bounces: 1, agents: 1 }],
      ['require-progress-meter', { bounces: 1, agents: 1 }],
    ]);
  });

  test('the text report prints the hook block and Stop-hook bounce blocks after the subagent reports', () => {
    const r = fixture()();
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/\nhook blocks by hook\n\s+rm-tmp-guard\s+2 blocks, 1 agents, 1 same call again\n\s+graphify-search-nudge\s+1 blocks, 1 agents, 0 same call again, 1 graph query after\n/);
    expect(r.stdout).toMatch(/\nStop-hook bounces by kind\n\s+require-exit-code\s+1 bounces, 1 agents\n\s+require-progress-meter\s+1 bounces, 1 agents\n/);
    expect(r.stdout.indexOf('subagent reports')).toBeGreaterThan(-1);
    expect(r.stdout.indexOf('hook blocks by hook')).toBeGreaterThan(r.stdout.indexOf('subagent reports'));
    expect(r.stdout.indexOf('Skill loads by name')).toBeGreaterThan(r.stdout.indexOf('Stop-hook bounces by kind'));
  });

  test('existing rows still count one main session and one subagent run', () => {
    const r = fixture()();
    expect(r.stdout).toMatch(/\nmain sessions\s+1\n/);
    expect(r.stdout).toMatch(/\nsubagent runs\s+1\n/);
  });

  test('both blocks print (none) when no transcript has friction', () => {
    const r = fixture()('--since', '2026-12-03');
    expect(r.stdout).toMatch(/\nhook blocks by hook\n\s+\(none\)\n/);
    expect(r.stdout).toMatch(/\nStop-hook bounces by kind\n\s+\(none\)\n/);
  });

  test('no fixture text appears in the text or --json output', () => {
    const run = fixture();
    const outs = [run().stdout, run('--json').stdout];
    expect(outs[1]).toContain('hookBlocks');
    for (const o of outs) expect(o).not.toContain(SECRET);
  });
});

describe('hook friction across a resumed or copied transcript', () => {
  test('a block and a bounce repeated in a later copy are counted once', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'session-metrics-hooks-dup-'));
    dirs.push(root);
    const proj = path.join(root, 'projects');
    const shared = [use(IN, 't1', 'Bash', rmCall), block(IN, 't1', 'rm-tmp-guard.py'), { ...bounce(IN, 'Cite the exit code.'), uuid: 'u1' }];
    writeJsonl(path.join(proj, 'a.jsonl'), shared);
    writeJsonl(path.join(proj, 'c.jsonl'), [...shared, use(IN, 't9', 'Bash', { command: 'ls' })]);
    const j = spawnSync(process.execPath, [SCRIPT, '--repo', root, '--projects-dir', proj, '--registry', path.join(root, 'none.json'), '--json'], { cwd: root, env: ENV, encoding: 'utf8' });
    expect(j.status).toBe(0);
    const out = JSON.parse(j.stdout);
    expect(out.hookBlocks).toEqual({ 'rm-tmp-guard': { blocks: 1, sameCallAgain: 0, agents: 1 } });
    expect(out.stopHookBounces).toEqual({ 'require-exit-code': { bounces: 1, agents: 1 } });
  });

  test('a same call again that only the later copy holds is counted on the kept block', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'session-metrics-hooks-resume-'));
    dirs.push(root);
    const proj = path.join(root, 'projects');
    const shared = [use(IN, 't1', 'Bash', rmCall), block(IN, 't1', 'rm-tmp-guard.py'), { ...bounce(IN, 'Cite the exit code.'), uuid: 'u1' }];
    writeJsonl(path.join(proj, 'a.jsonl'), shared);
    writeJsonl(path.join(proj, 'c.jsonl'), [...shared, use(IN, 't9', 'Bash', rmCall)]);
    const j = spawnSync(process.execPath, [SCRIPT, '--repo', root, '--projects-dir', proj, '--registry', path.join(root, 'none.json'), '--json'], { cwd: root, env: ENV, encoding: 'utf8' });
    expect(j.status).toBe(0);
    expect(JSON.parse(j.stdout).hookBlocks).toEqual({ 'rm-tmp-guard': { blocks: 1, sameCallAgain: 1, agents: 1 } });
  });
});
