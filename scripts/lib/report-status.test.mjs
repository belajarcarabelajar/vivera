import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { classifyReport, renderReports } from './report-status.mjs';
import { readTranscript, summarize } from '../session-metrics.mjs';

const SECRET = 'ghp_FAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE1234';
const NO_LINES = { notRead: false, impact: false, leastSure: false };
const dirs = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('classifyReport status', () => {
  test.each([
    ['**Done.** all chunks green', 'done'],
    ['needs-input: which branch?', 'needs-input'],
    ['Blocked - no access to the box', 'blocked'],
    ['Failed. the build broke', 'failed'],
    ['  done', 'done'],
    ['Finished the work', 'other'],
    ['42 files changed', 'other'],
  ])('%p is %p', (text, status) => {
    expect(classifyReport(text).status).toBe(status);
  });

  test.each([[''], ['   \n '], [undefined], [null]])('%p is missing', (text) => {
    expect(classifyReport(text)).toEqual({ status: 'missing', lines: NO_LINES });
  });
});

describe('classifyReport lines', () => {
  test('each line flag is set at a line start, with spaces, list markers and backticks', () => {
    const text = ['done', '  - `IMPACT: docs - stale - rg x`', '* PREMISE: fact false - cmd', '1. LEAST SURE: a.mjs:3 - why', 'NOT READ: none'].join('\n');
    expect(classifyReport(text).lines).toEqual({ notRead: true, impact: true, leastSure: true });
    expect(classifyReport('done\nNot read: none').lines).toEqual({ ...NO_LINES, notRead: true });
  });

  test('the words in the middle of a sentence do not count', () => {
    const text = 'done, I have not read: the plan, and the IMPACT: none. My PREMISE: ok and LEAST SURE: x';
    expect(classifyReport(text).lines).toEqual(NO_LINES);
  });

  test('the result carries only the status and the flags, never the text', () => {
    const r = classifyReport(`done ${SECRET}\nNot read: ${SECRET}`);
    expect(Object.keys(r).sort()).toEqual(['lines', 'status']);
    expect(JSON.stringify(r)).not.toContain(SECRET);
  });
});

const sub = (id, agentType, lastText) => ({
  calls: [{ id, usage: { input_tokens: 1, output_tokens: 1 }, tools: [], skills: [] }],
  firstTs: '2026-10-10T00:00:00Z', agentType, lastText,
});
const zero = { done: 0, 'needs-input': 0, blocked: 0, failed: 0, other: 0, missing: 0 };
const noCounts = { notRead: 0, impact: 0, leastSure: 0 };

describe('summarize subagent reports', () => {
  test('counts statuses and lines per agentType and never echoes report text', () => {
    const subs = [
      sub('a', ' chef ', `Done. ${SECRET}\nNot read: none\nLEAST SURE: x.mjs:1 - ${SECRET}`),
      sub('b', 'chef', ''),
      sub('c', 'staid', `blocked: ${SECRET}\nPREMISE: ${SECRET} false - cmd\nIMPACT: y`),
      sub('d', `leak ${SECRET}`, 'needs-input'),
    ];
    const s = summarize({ mains: [], subs, registry: null, fixes: null, window: {} });
    expect(s.subagentReportsByType).toEqual({
      chef: { runs: 2, status: { ...zero, done: 1, missing: 1 }, lines: { ...noCounts, notRead: 1, leastSure: 1 } },
      staid: { runs: 1, status: { ...zero, blocked: 1 }, lines: { ...noCounts, impact: 1 } },
      '<other>': { runs: 1, status: { ...zero, 'needs-input': 1 }, lines: noCounts },
    });
    expect(JSON.stringify(s)).not.toContain(SECRET);
    expect(JSON.stringify(s)).not.toContain('LEAST SURE: x');
  });

  test('readTranscript keeps the text of the last assistant message only, across streamed lines', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'report-status-'));
    dirs.push(root);
    const file = path.join(root, 'agent-1.jsonl');
    const asst = (ts, id, content) => ({ type: 'assistant', timestamp: ts, message: { id, model: 'claude-haiku-4-5', usage: { output_tokens: 1 }, content } });
    const lines = [
      asst('2026-10-10T00:00:01Z', 'm1', [{ type: 'text', text: 'Failed. early\nIMPACT: a' }, { type: 'tool_use', id: 't1', name: 'Bash', input: {} }]),
      { type: 'user', timestamp: '2026-10-10T00:00:02Z', message: { role: 'user', content: 'Blocked' } },
      asst('2026-10-10T00:00:03Z', 'm2', [{ type: 'text', text: `**Done.** ${SECRET}` }]),
      asst('2026-10-10T00:00:04Z', 'm2', [{ type: 'text', text: 'Not read: none' }]),
    ];
    fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    const t = await readTranscript(file);
    expect(JSON.stringify(t.calls)).not.toContain(SECRET);
    const s = summarize({ mains: [], subs: [{ ...t, agentType: 'chef' }], registry: null, fixes: null, window: {} });
    expect(s.subagentReportsByType.chef).toEqual({ runs: 1, status: { ...zero, done: 1 }, lines: { ...noCounts, notRead: 1 } });
  });

  test('readTranscript keeps the text of a message whose id comes back after another message', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'report-status-'));
    dirs.push(root);
    const file = path.join(root, 'agent-2.jsonl');
    const asst = (ts, id, content) => ({ type: 'assistant', timestamp: ts, message: { id, model: 'claude-haiku-4-5', usage: { output_tokens: 1 }, content } });
    const lines = [
      asst('2026-10-10T00:00:01Z', 'a', [{ type: 'text', text: 'Done.\nLEAST SURE: none' }]),
      asst('2026-10-10T00:00:02Z', 'b', [{ type: 'thinking', thinking: 'x' }]),
      asst('2026-10-10T00:00:03Z', 'a', [{ type: 'tool_use', id: 't9', name: 'Bash', input: {} }]),
    ];
    fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    const t = await readTranscript(file);
    const s = summarize({ mains: [], subs: [{ ...t, agentType: 'chef' }], registry: null, fixes: null, window: {} });
    expect(s.subagentReportsByType.chef).toEqual({ runs: 1, status: { ...zero, done: 1 }, lines: { ...noCounts, leastSure: 1 } });
  });

  test('renderReports prints counts per agentType under its title', () => {
    const reports = {
      chef: { runs: 2, status: { ...zero, done: 1, missing: 1 }, lines: { ...noCounts, notRead: 2 } },
    };
    expect(renderReports(reports, 8)).toEqual([
      '', 'subagent reports by agentType',
      '  chef    runs 2: done 1, missing 1; Not read 2, IMPACT 0, LEAST SURE 0',
    ]);
    expect(renderReports({}, 8)).toEqual(['', 'subagent reports by agentType', '  (none)']);
  });
});
