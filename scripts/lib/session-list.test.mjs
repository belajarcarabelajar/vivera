import { describe, expect, test } from 'bun:test';
import { planWrites } from '../../.claude/hooks/require-progress-meter.mjs';
import { bestCopy, buildRows, readSignals, renderDetail, renderList } from './session-list.mjs';

const NOW = Date.parse('2027-01-02T12:00:00Z');
const H = 3600000;
const PLAN = '### Task T1: Build\n- [x] write it\n\n### Task T2: Upload\n- [ ] send it\n';
const slot = (plan, session, state, extra = {}) => ({ plan, session, state, repo: '/r/shop', worktree: `/wt/${session}`, branch: `${plan}/${session}`, pr: null, ...extra });
const rowsOf = (sessions, { plans = {}, last = {}, waiting } = {}) => buildRows({
  sessions, now: NOW, waiting: new Set(waiting), readPlan: ([s]) => plans[s.plan] ?? null, lastActive: (p) => NOW - (last[p] ?? 1) * H,
});
const approved = { text: PLAN, status: 'Approved' };

describe('which plans are listed', () => {
  test('a plan whose pull requests all merged stays listed while a step is open', () => {
    const [row] = rowsOf([slot('p', 'a', 'merged', { pr: 7 })], { plans: { p: approved } });
    expect([row.done, row.total, row.current]).toEqual([1, 2, 'Task T2: Upload']);
  });
  test('several sessions of one plan give one row', () => {
    expect(rowsOf([slot('p', 'a', 'merged'), slot('p', 'b', 'active')], { plans: { p: approved } })).toHaveLength(1);
  });
  test('a finished plan with no open session is left out, and one with an open session asks to be closed', () => {
    const done = { text: PLAN, status: 'Complete' };
    expect(rowsOf([slot('p', 'a', 'merged')], { plans: { p: done } })).toEqual([]);
    expect(rowsOf([slot('p', 'a', 'isolated')], { plans: { p: done } })[0].kind).toBe('close');
  });
  test('an ended session whose plan file is gone is left out', () => {
    expect(rowsOf([slot('p', 'a', 'closed')])).toEqual([]);
  });
});

describe('stale copies', () => {
  const copy = (done, status = 'Approved') => ({ status, text: '### Task T1: x\n' + '- [x] a\n'.repeat(done) + '- [ ] b\n'.repeat(20 - done) });
  test('the copy with more steps done wins, in either order', () => {
    expect(bestCopy([copy(1), copy(18)])).toEqual(copy(18));
    expect(bestCopy([copy(18), copy(1)])).toEqual(copy(18));
  });
  test('a finished copy beats one with more ticks', () => {
    expect(bestCopy([copy(9), copy(2, 'Complete')]).status).toBe('Complete');
  });
  test('a copy with more steps beats an older finished one, in either order', () => {
    const reopened = { text: `${copy(3).text}\n- [ ] new work\n`, status: 'Approved' };
    expect(bestCopy([copy(3, 'Complete'), reopened])).toBe(reopened);
    expect(bestCopy([reopened, copy(3, 'Complete')])).toBe(reopened);
  });
});

describe('nothing drops out without a sign', () => {
  test('an ended plan with no file is reported', () => {
    const lost = [];
    buildRows({ sessions: [slot('p', 'a', 'merged')], now: NOW, readPlan: () => null, lastActive: () => NOW, onLost: (p) => lost.push(p) });
    expect(lost).toEqual(['p']);
    expect(renderList([], { now: NOW, lost: 1 })).toContain('1 plans of ended sessions');
  });
  test('a waiting transcript without a listed plan gets its own row', () => {
    const ask = { plan: null, id: '0a1b2c3d-4e5f', where: 'shop', last: NOW };
    const [row] = buildRows({ sessions: [], asks: [ask], now: NOW, readPlan: () => null, lastActive: () => NOW });
    expect([row.kind, row.plan, row.repos]).toEqual(['needs', 'session 0a1b2c3d', ['shop']]);
    expect(renderDetail(row, { now: NOW })).toContain('claude --resume 0a1b2c3d-4e5f');
  });
});

describe('labels', () => {
  const kind = (state, opts) => rowsOf([slot('p', 'a', state)], opts)[0].kind;
  test('24 hours without activity turns running into quiet', () => {
    expect(kind('active', { plans: { p: approved }, last: { p: 24 } })).toBe('running');
    expect(kind('active', { plans: { p: approved }, last: { p: 25 } })).toBe('quiet');
  });
  test('an open pull request or an unanswered question needs the owner', () => {
    expect(kind('open', { plans: { p: approved }, last: { p: 90 } })).toBe('needs');
    expect(kind('active', { plans: { p: approved }, waiting: ['p'] })).toBe('needs');
  });
  test('a finished plan with an open pull request still needs the owner', () => {
    expect(kind('open', { plans: { p: { text: PLAN, status: 'Complete' } } })).toBe('needs');
  });
  test('a quiet session without a plan file is unclear, a busy one is running', () => {
    expect(kind('isolated', { last: { p: 90 } })).toBe('unclear');
    expect(kind('isolated')).toBe('running');
  });
  test('a quiet plan whose next step names a day that is not over waits for that day', () => {
    const due = (text, last = 50) => {
      const [row] = rowsOf([slot('p', 'a', 'merged')], { plans: { p: { text: `### Task T1: x\n- [ ] ${text}\n- [ ] later, 2029-01-01\n`, status: 'Approved' } }, last: { p: last } });
      return [row.kind, row.due];
    };
    expect(due('comment (timer posts it on 2027-01-05 19:05)')).toEqual(['waiting', '2027-01-05']);
    expect(due('closeout, due on 2, 3 and 4 January 2027')).toEqual(['waiting', '2027-01-04']);
    expect(due('today, 2027-01-02')).toEqual(['waiting', '2027-01-02']);
    expect(due('was due on 2027-01-01')).toEqual(['quiet', null]);
    expect(due('tutup rencana, 5 Januari 2027')).toEqual(['waiting', '2027-01-05']);
    expect(due('tick plans/2027-01-12-shop.md')).toEqual(['quiet', null]);
    expect(due('no day at all')).toEqual(['quiet', null]);
    expect(due('publish on 2027-01-05', 1)).toEqual(['running', null]);
  });
  test('a date does not push down a plan that needs the owner', () => {
    const dated = { text: '### Task T1: x\n- [ ] read back on 2027-01-05\n', status: 'Approved' };
    const rows = rowsOf([slot('old', 'a', 'open', { pr: 1 }), slot('new', 'b', 'open', { pr: 2 })], { plans: { old: approved, new: dated }, last: { old: 70, new: 50 } });
    expect(rows.map((r) => r.plan)).toEqual(['new', 'old']);
  });
  test('the next date comes first, shows in the row, and is never hidden as old', () => {
    const on = (day) => ({ text: `### Task T8: Publish\n- [ ] Step 4: read back on ${day}\n`, status: 'Approved' });
    const rows = rowsOf([slot('late', 'a', 'merged'), slot('soon', 'b', 'merged')], { plans: { late: on('2027-01-08'), soon: on('2027-01-03') }, last: { late: 50, soon: 40 * 24 } });
    expect(renderList(rows, { now: NOW }).split('\n').slice(0, 2)).toEqual([
      'WAITS FOR DATE  soon  shop  0/1  until 2027-01-03: T8: read back on 2027-01-03  40 d',
      'WAITS FOR DATE  late  shop  0/1  until 2027-01-08: T8: read back on 2027-01-08  2 d',
    ]);
  });
  test('what waits on the owner comes first', () => {
    const rows = rowsOf([slot('run', 'a', 'active'), slot('old', 'b', 'active'), slot('ask', 'c', 'open', { pr: 9 })], { plans: { run: approved, old: approved, ask: approved }, last: { old: 50, ask: 70 } });
    expect(rows.map((r) => r.plan)).toEqual(['ask', 'old', 'run']);
  });
});

describe('output', () => {
  test('a row shows the label, name, repository, progress, next step and age', () => {
    const out = renderList(rowsOf([slot('2027-01-01-shop-page', 'a', 'active')], { plans: { '2027-01-01-shop-page': approved }, last: { '2027-01-01-shop-page': 50 } }), { now: NOW });
    expect(out.split('\n')[0]).toBe('QUIET  shop-page  shop  1/2  T2: send it  2 d');
  });
  test('plans quiet for over 30 days are counted, not dropped, and never when a session is open', () => {
    const rows = rowsOf([slot('old', 'a', 'merged'), slot('held', 'b', 'active')], { plans: { old: approved, held: approved }, last: { old: 31 * 24, held: 31 * 24 } });
    const out = renderList(rows, { now: NOW });
    expect(out).toContain('1 more without activity');
    expect(out).toContain('held');
    expect(renderList(rows, { now: NOW, showOld: true }).split('\n').filter((l) => l.startsWith('QUIET'))).toHaveLength(2);
  });
  test('Indonesian labels', () => {
    const rows = rowsOf([slot('p', 'a', 'open', { pr: 9 })], { plans: { p: approved } });
    expect(renderList(rows, { now: NOW, lang: 'id' })).toStartWith('BUTUH LU  p  shop  1/2  PR #9 masih terbuka  1 jam');
  });
  test('the detail view names each session, its pull request and its folder', () => {
    const out = renderDetail(rowsOf([slot('p', 'a', 'merged', { pr: 7 }), slot('p', 'b', 'active')], { plans: { p: approved } })[0], { now: NOW });
    expect(out).toMatch(/merged\s+#7\s+a$/m);
    expect(out).toMatch(/active\s+-\s+b\s+\/wt\/b$/m);
  });
});

describe('a saved request', () => {
  const asked = slot('2027-01-01-price', 'shop-price', 'active', { request: 'sell it for 149\nno discount' });
  const rows = (opts) => rowsOf([slot('2027-01-01-price', 'first', 'closed'), asked], opts);
  test('an open session without a plan file is listed with its request named, not shown, and never as unclear', () => {
    for (const [hours, label] of [[1, 'RUNNING'], [90, 'QUIET']]) {
      const out = renderList(rows({ last: { '2027-01-01-price': hours } }), { now: NOW });
      expect(out).toMatch(new RegExp(`^${label}  price  shop  -  no plan file, its request is saved  `));
      expect(out).not.toContain('149');
    }
    expect(renderList(rows(), { now: NOW, lang: 'id' })).toContain('tanpa berkas rencana, permintaannya tersimpan  ');
  });
  test('the detail view shows the whole request, the branch and the worktree', () => {
    const out = renderDetail(rows()[0], { now: NOW });
    expect(out).toContain('/wt/shop-price\n');
    expect(out).toContain('  branch: 2027-01-01-price/shop-price\n  saved request:\n    sell it for 149\n    no discount');
    expect(out).not.toContain('2027-01-01-price/first');
    expect(renderDetail(rows()[0], { now: NOW, lang: 'id' })).toContain('  permintaan tersimpan:\n    sell it for 149');
  });
  test('the detail view drops control characters, except a new line and a tab', () => {
    const [row] = rowsOf([slot('p', 'a', 'active', { request: 'one\u001b[2J\u0007\u009b\r\n\ttwo\rhidden\u007f \u2713' })]);
    expect(renderDetail(row, { now: NOW })).toEndWith('saved request:\n    one[2J\n    \ttwohidden \u2713');
  });
  test('a session with a plan file shows it too, and the list keeps its next step', () => {
    const row = rows({ plans: { '2027-01-01-price': approved } });
    expect(renderDetail(row[0], { now: NOW })).toContain('sell it for 149');
    expect(renderList(row, { now: NOW })).toContain('T2: send it');
  });
});

describe('transcript signals', () => {
  const use = (name, input, id = 't1') => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
  const result = (id) => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id }] } });
  const typed = JSON.stringify({ type: 'user', message: { content: 'go on' } });
  const claim = use('Bash', { command: 'bun scripts/pr-registry.mjs claim --plan 2027-01-01-shop --session a' });
  const script = use('REPL', { code: 'await tools.AskUserQuestion({questions: []})' });
  const sent = (id, n) => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: `(dispatched #${n})` }] } });
  const ended = (n, status = 'settled') => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'poll', content: [{ type: 'text', text: `<event nonce="x" kind="repl-eval" eval="${n}" status="${status}">` }] }] } });
  const known = new Set(['2027-01-01-shop', '2027-01-03-path', '2027-01-04-v2.beta', '2027-01-05-app']);
  const signals = (...lines) => readSignals(lines.join('\n'), { planWrites, known });

  test('the last claim or plan write names the plan', () => {
    const edit = use('Edit', { file_path: '/r/docs/code-plan/plans/2027-01-02-other.md', old_string: 'a', new_string: 'b' });
    expect(signals(claim).plan).toBe('2027-01-01-shop');
    expect(signals(claim, edit).plan).toBe('2027-01-02-other');
  });
  test('a companion file and a claim by path name the plan itself', () => {
    expect(signals(use('Write', { file_path: '/r/docs/code-plan/plans/2027-01-02-other.evidence.md', content: 'x' })).plan).toBe('2027-01-02-other');
    expect(signals(use('Bash', { command: 'bun scripts/pr-registry.mjs claim --plan docs/code-plan/plans/2027-01-03-path.md --session a' })).plan).toBe('2027-01-03-path');
  });
  test('a claim the registry does not hold is only text', () => {
    expect(signals(claim, use('Bash', { command: 'echo "pr-registry.mjs claim --plan 2027-01-09-example"' })).plan).toBe('2027-01-01-shop');
  });
  test('a plan id with a dot is kept whole', () => {
    const wrote = (name) => signals(use('Write', { file_path: `/r/docs/code-plan/plans/${name}.md`, content: 'x' })).plan;
    expect(wrote('2027-01-04-v2.1-setup')).toBe('2027-01-04-v2.1-setup');
    expect(wrote('2027-01-04-v2.beta')).toBe('2027-01-04-v2.beta');
    expect(wrote('2027-01-04-v2.1-setup.evidence')).toBe('2027-01-04-v2.1-setup');
    expect(wrote('2027-01-05-app.round2.evidence')).toBe('2027-01-05-app');
  });
  test('a question asked from a script stays open while the session works on, until that script ends', () => {
    const next = [use('REPL', { code: 'next()' }, 't2'), sent('t2', 8), ended(8)];
    expect(signals(script, sent('t1', 7), ...next).waiting).toBe(true);
    expect(signals(script, sent('t1', 7), ended(7, 'late')).waiting).toBe(true);
    expect(signals(script, sent('t1', 7), ...next, ended(7)).waiting).toBe(false);
  });
  test('a script whose output came back at once is over', () => {
    expect(signals(script, result('t1')).waiting).toBe(false);
  });
  test('a notice, a summary, and a subagent record leave the question waiting', () => {
    const ask = use('AskUserQuestion', {}, 'q1');
    const user = (extra, content = 'x') => JSON.stringify({ type: 'user', message: { content }, ...extra });
    expect(signals(ask, user({}, '<task-notification>done'), user({ isMeta: true }), user({ isCompactSummary: true }), user({ isSidechain: true })).waiting).toBe(true);
  });
  test('a direct question waits until its own result arrives', () => {
    const ask = use('AskUserQuestion', { questions: [] }, 'q1');
    expect(signals(claim, ask, result('other')).waiting).toBe(true);
    expect(signals(claim, ask, result('q1')).waiting).toBe(false);
  });
  test('a question asked from a script waits until its answer is recorded', () => {
    expect(signals(claim, script, sent('t1', 7)).waiting).toBe(true);
    expect(signals(claim, script, sent('t1', 7), use('AskUserQuestion', {}, 'repl_1'), result('repl_1')).waiting).toBe(false);
  });
  test('typed text ends the wait, and a cut first line is skipped', () => {
    expect(signals('{"type":"user","mess', script, typed).waiting).toBe(false);
  });
});
