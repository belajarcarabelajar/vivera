// scripts/plan-close-loop-child-plans.test.mjs
//
// Per-item plans of a batch (plan 2026-11-29-close-loop-child-plans): a session
// claimed under a batch plan id whose own plan `<batch date>-<session>.md` exists
// with ultra-plan frontmatter gets a derived row, so --due, --keep-open, --flip and
// plan-closeout --audit see that plan through its own merged session.

import './lib/local-runner-env.mjs';
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// Namespace imports, so a missing export fails its own test instead of the whole file.
import * as planFile from './lib/registry-plan-file.mjs';
import * as loop from './plan-close-loop.mjs';
import * as closeout from './plan-closeout.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const BATCH = '2026-11-28-batch';
const ITEMS = ['item-a', 'item-b', 'item-c', 'item-d'];
const OTHERS = ['found', 'polish', 'close', 'end'];

const dirs = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true });
});
const tmp = (p) => {
  const d = mkdtempSync(path.join(tmpdir(), p));
  dirs.push(d);
  return d;
};

const plan = (id, status) => ['---', 'schema: ultra-plan/v1', `plan_id: ${id}`, `status: ${status}`, 'tasks: []', '---', '', `# ${id}`, ''].join('\n');

// A Complete batch plan, eight merged sessions under it, four with an Approved item plan.
function fixture({ extra = {}, sessionsExtra = [] } = {}) {
  const repo = tmp('child-plans-repo-');
  const dir = path.join(repo, 'docs', 'code-plan', 'plans');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${BATCH}.md`), plan(BATCH, 'Complete'));
  for (const s of ITEMS) writeFileSync(path.join(dir, `2026-11-28-${s}.md`), plan(`2026-11-28-${s}`, 'Approved'));
  for (const [name, text] of Object.entries(extra)) writeFileSync(path.join(dir, name), text);
  const sessions = [...ITEMS, ...OTHERS].map((s) => ({ session: s, plan: BATCH, state: 'merged', repo }));
  sessions.push(...sessionsExtra.map((s) => ({ repo, ...s })));
  const registry = path.join(tmp('child-plans-reg-'), 'pr.registry.json');
  writeFileSync(registry, JSON.stringify({ sessions }, null, 2));
  return { repo, registry, sessions };
}

const itemIds = ITEMS.map((s) => `2026-11-28-${s}`).sort();
const readPlan = (s) => {
  const file = planFile.planFileOf(s, null);
  return { file, text: existsSync(file) ? readFileSync(file, 'utf8') : null };
};
const planStatusOf = (s) => {
  const t = readPlan(s).text;
  return t ? (t.match(/^status:\s*(\S+)/m) ?? [])[1] ?? null : null;
};

test('withChildPlans adds one row per item plan, keeping the session state and naming the plan file', () => {
  const fx = fixture();
  const rows = planFile.withChildPlans(fx.sessions, null);
  const derived = rows.filter((r) => r.plan !== BATCH);
  assert.deepEqual(derived.map((r) => r.plan).sort(), itemIds);
  for (const r of derived) {
    assert.equal(r.state, 'merged');
    assert.equal(planFile.planFileOf(r, null), path.join(fx.repo, 'docs', 'code-plan', 'plans', `${r.plan}.md`));
  }
  assert.equal(rows.filter((r) => r.plan === BATCH).length, 8, 'the batch rows stay');
});

test('an item plan without ultra-plan frontmatter, or a missing one, adds no row', () => {
  const fx = fixture({ extra: { '2026-11-28-found.md': '# found\n\nStatus: approved by Iwan\n' } });
  const derived = planFile.withChildPlans(fx.sessions, null).filter((r) => r.plan !== BATCH);
  assert.deepEqual(derived.map((r) => r.plan).sort(), itemIds);
});

test('dueList over the derived rows lists exactly the four item plans and no NO-FILE row', () => {
  const fx = fixture();
  const sessions = planFile.withChildPlans(fx.sessions, null);
  const measure = () => [{ id: 'T1', state: 'DONE' }];
  const { plans } = loop.dueList({ sessions, readPlan, measure, fallbackRepo: null });
  assert.deepEqual(plans.map((p) => p.plan).sort(), itemIds);
  assert.equal(plans.filter((p) => p.verdict === 'NO-FILE').length, 0);
});

test('auditCloseout lists the item plans; an item with an open session is not landed', () => {
  const fx = fixture({ sessionsExtra: [{ session: 'item-a', plan: BATCH, state: 'active' }] });
  const rows = closeout.auditCloseout({ sessions: planFile.withChildPlans(fx.sessions, null), planStatusOf });
  assert.deepEqual(rows.map((r) => r.plan).sort(), itemIds.filter((id) => id !== '2026-11-28-item-a'));
});

test('--keep-open accepts an item plan id from the registry', () => {
  const fx = fixture();
  const r = Bun.spawnSync(['bun', path.join(here, 'plan-close-loop.mjs'), '--keep-open', '2026-11-28-item-b', '--registry', fx.registry, '--reason', 'waiting'], {
    stdout: 'pipe', stderr: 'pipe', env: { ...process.env, VIVERA_CLOSEOUT_STATE: tmp('child-plans-state-') },
  });
  assert.equal(r.exitCode, 0, r.stderr.toString());
  assert.match(r.stdout.toString(), /kept open: 2026-11-28-item-b/);
});

test('plan-closeout --audit lists the item plans', () => {
  const fx = fixture();
  const r = Bun.spawnSync(['bun', path.join(here, 'plan-closeout.mjs'), '--audit', '--registry', fx.registry], { stdout: 'pipe', stderr: 'pipe' });
  const out = r.stdout.toString();
  for (const id of itemIds) assert.match(out, new RegExp(`^${id}\\t`, 'm'), out);
});
