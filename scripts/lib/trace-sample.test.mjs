import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  buildReport, checkStop, parseNotes, phaseAtTurn, renderNotes, renderShow, repoGroup, sampleSessions, scanRecords,
} from './trace-sample.mjs';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'trace-sample.mjs');
const SECRET = 'ghp_FAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE1234';
const SINCE = '2026-11-01';
const DAY = 86400000;

const dirs = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-sample-'));
  dirs.push(d);
  return d;
};

const user = (sid, content, extra = {}) => ({ type: 'user', sessionId: sid, message: { role: 'user', content }, ...extra });
const asst = (sid, content) => ({ type: 'assistant', sessionId: sid, message: { id: 'm-' + Math.random(), content } });
const skill = (sid, name) => asst(sid, [{ type: 'tool_use', id: 't-' + name, name: 'Skill', input: { skill: name } }]);
const toolResult = (sid) => user(sid, [{ type: 'tool_result', tool_use_id: 'x', content: 'Base directory for this skill: /h/.claude/skills/vivera-rules' }]);

function writeJsonl(file, lines, mtimeMs) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  const t = new Date(mtimeMs);
  fs.utimesSync(file, t, t);
}

// Matches: sess-a (newer of two files), sess-long (41 user turns), sess-c (REPL tools.Skill).
// Skipped: the subagent file, sess-old (before --since), sess-n and sess-m (no pipeline skill).
function fakeRoots() {
  const root = tmp();
  const base = Date.parse(SINCE);
  const viv = path.join(root, '-home-u-vivera');
  const bcb = path.join(root, '-home-u-Proyek-bcb');
  writeJsonl(path.join(viv, 'a1.jsonl'), [user('sess-a', 'first try'), skill('sess-a', 'vivera')], base + 2 * DAY);
  writeJsonl(path.join(viv, 'a2.jsonl'), [
    user('sess-a', '<command-message>vivera</command-message>\n<command-name>/vivera</command-name>'),
    user('sess-a', 'resumed'),
  ], base + 5 * DAY);
  writeJsonl(path.join(viv, 'sess-a', 'subagents', 'agent-1.jsonl'), [skill('sess-a', 'vivera')], base + 6 * DAY);
  writeJsonl(path.join(viv, 'old.jsonl'), [skill('sess-old', 'vivera')], base - DAY);
  const longLines = [user('sess-long', [{ type: 'text', text: 'Base directory for this skill: /h/.claude/skills/vivera-rules\n\n# Rules' }], { isMeta: true })];
  for (let i = 0; i < 41; i++) longLines.push(user('sess-long', 'question ' + i));
  writeJsonl(path.join(viv, 'mid.jsonl'), [skill('sess-mid', 'vivera'), ...Array.from({ length: 30 }, () => toolResult('sess-mid')), ...Array.from({ length: 5 }, (_, i) => user('sess-mid', 'q' + i))], base + 3 * DAY);
  writeJsonl(path.join(viv, 'long.jsonl'), longLines, base + 3 * DAY);
  writeJsonl(path.join(bcb, 'c.jsonl'), [
    user('sess-c', 'go'),
    asst('sess-c', [{ type: 'tool_use', id: 'r1', name: 'REPL', input: { code: "await tools.Skill({skill: 'super-ultra-code-plan'})" } }]),
  ], base + 4 * DAY);
  writeJsonl(path.join(bcb, 'n.jsonl'), [user('sess-n', 'hi'), skill('sess-n', 'graphify'), toolResult('sess-n')], base + 4 * DAY);
  writeJsonl(path.join(bcb, 'm.jsonl'), [user('sess-m', 'hi'), skill('sess-m', 'vivera-tdd')], base + 4 * DAY);
  return root;
}

describe('sampleSessions', () => {
  test('keeps qualifying main sessions, newest copy per session id, inside the window', async () => {
    const root = fakeRoots();
    const r = await sampleSessions({ roots: [root], since: SINCE, n: 10, seed: '7' });
    expect(r.matched).toBe(4);
    const ids = r.picked.map((p) => p.sessionId).sort();
    expect(ids).toEqual(['sess-a', 'sess-c', 'sess-long', 'sess-mid']);
    expect(r.picked.find((p) => p.sessionId === 'sess-mid').bucket).toBe('short');
    const a = r.picked.find((p) => p.sessionId === 'sess-a');
    expect(path.basename(a.file)).toBe('a2.jsonl');
    expect(a.group).toBe('vivera');
    expect(r.picked.find((p) => p.sessionId === 'sess-c').group).toBe('bcb');
    expect(r.picked.find((p) => p.sessionId === 'sess-long').bucket).toBe('long');
    expect(a.bucket).toBe('short');
  });

  test('round-robins across group and length strata', async () => {
    const root = fakeRoots();
    const r = await sampleSessions({ roots: [root], since: SINCE, n: 2, seed: '7' });
    expect(r.picked.map((p) => p.sessionId)).toEqual(['sess-c', 'sess-long']);
  });

  test('same seed gives the same list', async () => {
    const root = tmp();
    const viv = path.join(root, '-home-u-vivera');
    for (let i = 0; i < 8; i++) writeJsonl(path.join(viv, 's' + i + '.jsonl'), [skill('s' + i, 'vivera-rules')], Date.parse(SINCE) + DAY);
    const one = await sampleSessions({ roots: [root], since: SINCE, n: 5, seed: 'abc' });
    const two = await sampleSessions({ roots: [root], since: SINCE, n: 5, seed: 'abc' });
    expect(one.picked.map((p) => p.sessionId)).toEqual(two.picked.map((p) => p.sessionId));
    expect(one.picked).toHaveLength(5);
  });

  test('notes table has empty owner columns and a header line with the sample facts', async () => {
    const root = fakeRoots();
    const r = await sampleSessions({ roots: [root], since: SINCE, n: 10, seed: '7' });
    const md = renderNotes(r, { roots: [root], since: SINCE, n: 10, seed: '7' });
    expect(md).toContain('| # | session | repo | bucket | file | turn | phase | note | acceptable | mode |');
    expect(md).toContain('matched: 4');
    expect(md).toContain('fewer than n');
    const rows = parseNotes(md);
    expect(rows).toHaveLength(4);
    expect(rows.every((x) => x.turn === '' && x.mode === '' && x.acceptable === '')).toBe(true);
  });
});

function phasedTranscript() {
  const f = path.join(tmp(), 'p.jsonl');
  const tool = (name, input = {}) => asst('s', [{ type: 'tool_use', id: 'u-' + Math.random(), name, input }]);
  writeJsonl(f, [
    user('s', 'build it ' + SECRET),
    skill('s', 'vivera'),
    toolResult('s'),
    user('s', [{ type: 'text', text: 'Base directory for this skill: /h/.claude/skills/vivera-brainstorm\n\n# Brainstorm' }], { isMeta: true }),
    tool('Bash', { command: 'ls' }),
    user('s', [{ type: 'tool_result', tool_use_id: 'b', content: 'ok' }]),
    tool('Bash', { command: 'pwd' }),
    tool('Read', { file_path: '/x' }),
    asst('s', [{ type: 'text', text: 'x'.repeat(700) }]),
    asst('s', [{ type: 'text', text: 'y'.repeat(700) }]),
    user('s', 'approved'),
    tool('REPL', { code: "await tools.Skill({skill: 'sucp-tdd-debug'})" }),
    user('s', '<system-reminder>ignore me</system-reminder>'),
    user('s', '<task-notification>done</task-notification>'),
    user('s', '<command-message>vivera-ship</command-message>\n<command-name>/vivera-ship</command-name>'),
    user('s', 'next'),
  ], Date.now());
  return f;
}

describe('show', () => {
  test('only human user messages start a turn', async () => {
    const r = await renderShow(phasedTranscript());
    expect(r.turns).toBe(3);
    const heads = r.text.split('\n').filter((l) => /^T\d+ /.test(l));
    expect(heads).toEqual(['T1 [classify]', 'T2 [design]', 'T3 [ship]']);
  });

  test('collapses consecutive tool calls and names skills', async () => {
    const { text } = await renderShow(phasedTranscript());
    const t1 = text.split('T2 [')[0];
    expect(t1).toContain('user: build it');
    expect(t1).toContain('tools: Skill(vivera)');
    expect(t1).toContain('tools: Bash x2, Read');
    expect(t1).not.toContain('Base directory');
    const t2 = text.split('T2 [')[1].split('T3 [')[0];
    expect(t2).toContain('tools: REPL, Skill(sucp-tdd-debug)');
  });

  test('cuts assistant texts at 300 chars, the last one of a turn at 600', async () => {
    const { text } = await renderShow(phasedTranscript());
    expect(text).toContain('x'.repeat(300));
    expect(text).not.toContain('x'.repeat(301));
    expect(text).toContain('y'.repeat(600));
    expect(text).not.toContain('y'.repeat(601));
  });

  test('marks a phase change inside a turn and looks up the phase at turn start', async () => {
    const f = phasedTranscript();
    const { text } = await renderShow(f);
    const t1 = text.split('T2 [')[0];
    expect(t1.indexOf('phase -> design')).toBeGreaterThan(t1.indexOf('tools: Skill(vivera)'));
    expect(t1.indexOf('phase -> design')).toBeLessThan(t1.indexOf('tools: Bash x2'));
    const t2 = text.split('T2 [')[1].split('T3 [')[0];
    expect(t2).toContain('phase -> tdd');
    expect(t2).toContain('phase -> ship');
    expect(await phaseAtTurn(f, 2)).toBe('design');
    expect(await phaseAtTurn(f, 3)).toBe('ship');
    // notes written from a show render cite turns the way show labels them
    expect(await phaseAtTurn(f, 'T3')).toBe('ship');
    expect(await phaseAtTurn(f, ' t2 ')).toBe('design');
  });

  test('CLI writes the render to --out and prints only the path and turn count', () => {
    const src = phasedTranscript();
    const out = path.join(tmp(), 'render.txt');
    const p = spawnSync(process.execPath, [CLI, 'show', src, '--out', out], { encoding: 'utf8' });
    expect(p.status).toBe(0);
    expect(p.stdout).not.toContain(SECRET);
    expect(p.stdout).toContain(out);
    expect(p.stdout).toContain('3 turns');
    expect(fs.readFileSync(out, 'utf8')).toContain(SECRET);
  });
});

const ROW_HEAD = '| # | session | repo | bucket | file | turn | phase | note | acceptable | mode |\n|---|---|---|---|---|---|---|---|---|---|\n';
const row = (i, { file = '', turn = '', phase = '', acc = '', mode = '' } = {}) => `| ${i} | s${i} | vivera | short | ${file} | ${turn} | ${phase} | note ${i} | ${acc} | ${mode} |`;

describe('report', () => {
  test('fills phase from the transcript and prints a phase-by-mode table', async () => {
    const f = phasedTranscript();
    const md = 'header line\n\n' + ROW_HEAD + [
      row(1, { file: f, turn: '3', acc: 'n', mode: 'skipped-gate' }),
      row(2, { phase: 'plan', acc: 'n', mode: 'skipped-gate' }),
      row(3, { phase: 'plan', acc: 'n', mode: 'wrong-tool' }),
      row(4, { acc: 'y' }),
    ].join('\n') + '\n';
    const text = await buildReport(parseNotes(md));
    expect(text).toMatch(/skipped-gate\s*\|\s*2/);
    expect(text).toMatch(/wrong-tool\s*\|\s*1/);
    expect(text).toContain('| phase | skipped-gate | wrong-tool |');
    expect(text).toContain('| ship | 1 | 0 |');
    expect(text).toContain('| plan | 1 | 1 |');
  });

  test('check-stop passes at 20 not-acceptable rows with modes', () => {
    const rows = parseNotes(ROW_HEAD + Array.from({ length: 20 }, (_, i) => row(i + 1, { acc: 'n', mode: 'm' + i })).join('\n'));
    expect(checkStop(rows).ok).toBe(true);
  });

  const quietTail = (last) => {
    const lines = [row(1, { acc: 'n', mode: 'a' }), row(2, { acc: 'n', mode: 'b' })];
    for (let i = 3; i <= last; i++) lines.push(row(i, { acc: i % 2 ? 'y' : 'n', mode: i % 2 ? '' : 'a' }));
    return parseNotes(ROW_HEAD + lines.join('\n'));
  };

  test('check-stop passes when 20 or more filled rows end in 10 with no new mode', () => {
    expect(checkStop(quietTail(22)).ok).toBe(true);
  });

  test('check-stop fails with fewer than 20 filled rows even when the last 10 add no new mode', () => {
    const r = checkStop(quietTail(12));
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('need at least 20 filled rows or 20 not-acceptable rows');
  });

  test('check-stop fails while new modes keep appearing', () => {
    const lines = Array.from({ length: 12 }, (_, i) => row(i + 1, { acc: 'y' }));
    for (let i = 13; i <= 22; i++) lines.push(row(i, { acc: 'n', mode: 'm' + i }));
    const r = checkStop(parseNotes(ROW_HEAD + lines.join('\n')));
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('new mode');
  });

  test('check-stop fails naming a not-acceptable row without a mode', () => {
    const lines = Array.from({ length: 20 }, (_, i) => row(i + 1, { acc: 'n', mode: i === 4 ? '' : 'm' }));
    const r = checkStop(parseNotes(ROW_HEAD + lines.join('\n')));
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('row 5');
  });
});

describe('repoGroup', () => {
  test.each([
    ['-home-u-Proyek-bcb', 'bcb'],
    ['-mnt-belajarcarabelajar-wt-bcb-wt-2026-12-01-fix', 'bcb'],
    ['-mnt-belajarcarabelajar-wt-bcb-wt-vivera-docs', 'bcb'],
    ['-mnt-belajarcarabelajar-wt-Snipset-wt-search', 'Snipset'],
    ['-mnt-belajarcarabelajar-wt-vivera-wt-eval-book-gaps', 'vivera'],
    ['-mnt-belajarcarabelajar-wt-social-media-wt-fb-psi', 'social-media'],
    ['-home-u-Proyek-social-media', 'social-media'],
    ['-home-u-vivera', 'vivera'],
    ['-home-u-Proyek-bcbx', 'other'],
    ['-home-u-Proyek-abcb', 'other'],
  ])('%s maps to %s', (dir, group) => {
    expect(repoGroup(dir)).toBe(group);
  });
});

describe('CLI', () => {
  test('show refuses an --out that is the input transcript or a .jsonl file', () => {
    const src = phasedTranscript();
    const before = fs.readFileSync(src, 'utf8');
    const same = spawnSync(process.execPath, [CLI, 'show', src, '--out', path.join(path.dirname(src), '.', path.basename(src))], { encoding: 'utf8' });
    expect(same.status).toBe(2);
    const jsonl = path.join(tmp(), 'other.jsonl');
    const ext = spawnSync(process.execPath, [CLI, 'show', src, '--out', jsonl], { encoding: 'utf8' });
    expect(ext.status).toBe(2);
    expect(fs.existsSync(jsonl)).toBe(false);
    expect(fs.readFileSync(src, 'utf8')).toBe(before);
  });

  test('show overwrites an existing non-transcript render', () => {
    const src = phasedTranscript();
    const out = path.join(tmp(), 'render.txt');
    fs.writeFileSync(out, 'old render');
    const p = spawnSync(process.execPath, [CLI, 'show', src, '--out', out], { encoding: 'utf8' });
    expect(p.status).toBe(0);
    expect(fs.readFileSync(out, 'utf8')).toContain('T1 [classify]');
  });

  test('sample --out refuses to overwrite an existing file', () => {
    const root = fakeRoots();
    const out = path.join(tmp(), 'notes.md');
    fs.writeFileSync(out, 'mine');
    const p = spawnSync(process.execPath, [CLI, 'sample', '--roots', root, '--since', SINCE, '--n', '2', '--seed', '1', '--out', out], { encoding: 'utf8' });
    expect(p.status).toBe(2);
    expect(fs.readFileSync(out, 'utf8')).toBe('mine');
  });

  test('usage error exits 2', () => {
    const p = spawnSync(process.execPath, [CLI, 'sample', '--n', '2'], { encoding: 'utf8' });
    expect(p.status).toBe(2);
  });
});

describe('streaming read', () => {
  const LIB = path.join(path.dirname(fileURLToPath(import.meta.url)), 'trace-sample.mjs');
  const MB = 1024 * 1024;

  // Written in 1 MB chunks so the test process never holds the whole file.
  function bigTranscript(lineCount) {
    const root = tmp();
    const file = path.join(root, '-home-u-vivera', 'big.jsonl');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const fd = fs.openSync(file, 'w');
    const pad = 'z'.repeat(400);
    let buf = JSON.stringify(user('big', 'go')) + '\n' + JSON.stringify(skill('big', 'vivera')) + '\n';
    for (let i = 0; i < lineCount - 2; i++) {
      const rec = i % 200 === 0 ? user('big', 'q' + i) : asst('big', [{ type: 'text', text: pad + i }]);
      buf += JSON.stringify(rec) + '\n';
      if (buf.length > MB) { fs.writeSync(fd, buf); buf = ''; }
    }
    fs.writeSync(fd, buf);
    fs.closeSync(fd);
    const t = new Date(Date.parse(SINCE) + DAY);
    fs.utimesSync(file, t, t);
    return { root, file };
  }

  // Peak RSS, not heapUsed after the call: once a whole-file reader returns, its
  // buffers are garbage, so a before/after heap reading cannot see them.
  // Opt-in with TRACE_SAMPLE_MEMTEST=1: it writes about 100 MB to os.tmpdir(),
  // a quota-limited tmpfs here. The scanRecords test below stays on as the
  // structural proof that the scan consumes an async iterator.
  test.if(process.env.TRACE_SAMPLE_MEMTEST === '1')('a scan over a transcript larger than 64 MB grows peak memory by less than 64 MB', () => {
    const { root, file } = bigTranscript(200_000);
    expect(fs.statSync(file).size).toBeGreaterThan(64 * MB);
    const child = path.join(tmp(), 'child.mjs');
    fs.writeFileSync(child, [
      'const lib = await import(process.env.TS_LIB);',
      'Bun.gc(true);',
      'const rss0 = process.resourceUsage().maxRSS;',
      'const h0 = process.memoryUsage().heapUsed;',
      "const r = await lib.sampleSessions({ roots: [process.env.TS_ROOT], since: process.env.TS_SINCE, n: 1, seed: '1' });",
      'const peak = process.resourceUsage().maxRSS;',
      'Bun.gc(true);',
      'const h1 = process.memoryUsage().heapUsed;',
      'console.log(JSON.stringify({ matched: r.matched, userTurns: r.picked[0]?.userTurns, peakGrowth: (peak - rss0) * 1024, heapGrowth: h1 - h0 }));',
    ].join('\n'));
    const p = spawnSync(process.execPath, [child], { encoding: 'utf8', env: { ...process.env, TS_LIB: LIB, TS_ROOT: root, TS_SINCE: SINCE } });
    expect(p.status).toBe(0);
    const m = JSON.parse(p.stdout.trim().split('\n').pop());
    console.log('[streaming read] file MB', (fs.statSync(file).size / MB).toFixed(1), 'peak RSS growth MB', (m.peakGrowth / MB).toFixed(1), 'heapUsed growth MB', (m.heapGrowth / MB).toFixed(1));
    expect(m.matched).toBe(1);
    expect(m.userTurns).toBe(1001);
    expect(m.peakGrowth).toBeLessThan(64 * MB);
  }, 120_000);

  test('scanRecords consumes an async iterator of records and never asks for a sync one', async () => {
    const recs = [user('s', 'hi'), skill('s', 'vivera'), user('s', 'again')];
    let i = 0;
    const lazy = {
      get [Symbol.iterator]() { throw new Error('materialised synchronously'); },
      [Symbol.asyncIterator]() {
        return { next: async () => (i < recs.length ? { value: recs[i++], done: false } : { value: undefined, done: true }) };
      },
    };
    expect(await scanRecords(lazy)).toEqual({ sessionId: 's', userTurns: 2, qualifies: true });
    expect(i).toBe(recs.length);
  });
});
