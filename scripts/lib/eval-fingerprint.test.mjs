import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scenarioFingerprint, staleIds } from './eval-fingerprint.mjs';
import { baselineMap } from './eval-repeat.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, '..', 'eval-run.mjs');
const STREAMS = path.join(HERE, '..', '..', 'evals', 'fixtures', 'streams');

const dirs = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

// Outside $HOME: the runner refuses a scratch root under it.
function tempRoot() {
  const root = fs.mkdtempSync('/tmp/eval-fingerprint-');
  dirs.push(root);
  return root;
}

function fixtures(root) {
  const dir = path.join(root, 'evals', 'fixtures');
  fs.mkdirSync(path.join(dir, 'tiny', 'lib'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'tiny', 'math.mjs'), 'export const add = (a, b) => a + b;\n');
  fs.writeFileSync(path.join(dir, 'tiny', 'lib', 'util.mjs'), 'export const id = (x) => x;\n');
  return dir;
}

const SCENARIO = { id: 's', prompt: 'p', fixture: 'tiny', max_turns: 4, permission_mode: 'dontAsk', assertions: [{ type: 'fixture_unchanged' }] };

describe('scenarioFingerprint', () => {
  test('is stable for the same scenario and fixture, whatever the key order', () => {
    const dir = fixtures(tempRoot());
    const reordered = { assertions: SCENARIO.assertions, fixture: 'tiny', id: 's', max_turns: 4, permission_mode: 'dontAsk', prompt: 'p' };
    expect(scenarioFingerprint(SCENARIO, dir)).toMatch(/^[0-9a-f]{16}$/);
    expect(scenarioFingerprint(reordered, dir)).toBe(scenarioFingerprint(SCENARIO, dir));
  });

  test('changes when the prompt or an assertion changes', () => {
    const dir = fixtures(tempRoot());
    const before = scenarioFingerprint(SCENARIO, dir);
    expect(scenarioFingerprint({ ...SCENARIO, prompt: 'q' }, dir)).not.toBe(before);
    expect(scenarioFingerprint({ ...SCENARIO, assertions: [{ type: 'fixture_changed' }] }, dir)).not.toBe(before);
  });

  test('changes when extra_allowed_tools changes or is dropped', () => {
    const dir = fixtures(tempRoot());
    const before = scenarioFingerprint({ ...SCENARIO, extra_allowed_tools: ['Bash(bun run build*)'] }, dir);
    expect(scenarioFingerprint({ ...SCENARIO, extra_allowed_tools: ['Bash(bun run check*)'] }, dir)).not.toBe(before);
    expect(scenarioFingerprint(SCENARIO, dir)).not.toBe(before);
  });

  test('changes when a fixture file changes, also in a subdirectory', () => {
    const dir = fixtures(tempRoot());
    const before = scenarioFingerprint(SCENARIO, dir);
    fs.writeFileSync(path.join(dir, 'tiny', 'lib', 'util.mjs'), 'export const id = (y) => y;\n');
    const afterEdit = scenarioFingerprint(SCENARIO, dir);
    expect(afterEdit).not.toBe(before);
    fs.writeFileSync(path.join(dir, 'tiny', 'extra.md'), 'x');
    expect(scenarioFingerprint(SCENARIO, dir)).not.toBe(afterEdit);
  });

  test('ignores files outside its own fixture, such as the skills under test', () => {
    const root = tempRoot();
    const dir = fixtures(root);
    const before = scenarioFingerprint(SCENARIO, dir);
    fs.mkdirSync(path.join(root, 'skills', 'vivera'), { recursive: true });
    fs.writeFileSync(path.join(root, 'skills', 'vivera', 'SKILL.md'), 'changed rules');
    fs.mkdirSync(path.join(dir, 'other'));
    fs.writeFileSync(path.join(dir, 'other', 'a.mjs'), 'x');
    expect(scenarioFingerprint(SCENARIO, dir)).toBe(before);
  });
});

describe('staleIds', () => {
  const baseline = baselineMap({ scenarios: [
    { id: 'same', pass: true, scenario_sha: 'aaaa' },
    { id: 'moved', pass: true, scenario_sha: 'bbbb' },
    { id: 'old', pass: true },
  ] });

  test('baselineMap keeps the fingerprint and records null when an entry predates it', () => {
    expect(baseline.get('moved').scenario_sha).toBe('bbbb');
    expect(baseline.get('old').scenario_sha).toBeNull();
  });

  test('lists only the ids whose baseline fingerprint differs from this run', () => {
    const now = new Map([['same', 'aaaa'], ['moved', 'cccc'], ['old', 'dddd'], ['new', 'eeee']]);
    expect(staleIds(baseline, now)).toEqual(['moved']);
  });
});

// The stub claude ends every run on a clean result after writing a file, so
// fixture_unchanged fails: a baseline that passed makes this run a regression.
const STUB = `#!/bin/sh
echo hello > greeting.txt
cat "@STREAMS@/ask.jsonl"
`;

function cli(root, ...args) {
  const stub = path.join(root, 'claude-stub.sh');
  fs.writeFileSync(stub, STUB.replace('@STREAMS@', STREAMS), { mode: 0o755 });
  const env = { ...process.env, EVAL_CLAUDE_BIN: stub, EVAL_TMP_ROOT: path.join(root, 'runs') };
  const r = spawnSync(process.execPath, [SCRIPT, '--scenarios', path.join(root, 'evals', 'scenarios'), '--no-sandbox', '--repeat', '1', ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env, timeout: 60_000,
  });
  return { code: r.status, out: r.stdout + r.stderr };
}

describe('eval-run with a baseline', () => {
  function setup() {
    const root = tempRoot();
    fixtures(root);
    const scen = path.join(root, 'evals', 'scenarios');
    fs.mkdirSync(scen, { recursive: true });
    fs.writeFileSync(path.join(scen, 's.json'), JSON.stringify(SCENARIO));
    const first = path.join(root, 'first.json');
    cli(root, '--out', first);
    return { root, first: JSON.parse(fs.readFileSync(first, 'utf8')) };
  }

  const withEntry = (report, patch) => ({ ...report, scenarios: report.scenarios.map((s) => ({ ...s, ...patch })) });

  test('records the scenario fingerprint in every scenario record', () => {
    const { root, first } = setup();
    const dir = path.join(root, 'evals', 'fixtures');
    expect(first.scenarios[0].scenario_sha).toBe(scenarioFingerprint(SCENARIO, dir));
  });

  test('compares an entry with the same fingerprint, and calls the flip a regression', () => {
    const { root, first } = setup();
    const base = path.join(root, 'base.json');
    fs.writeFileSync(base, JSON.stringify(withEntry(first, { pass: true, pass_rate: 1 })));
    const r = cli(root, '--out', path.join(root, 'o.json'), '--baseline', base);
    expect(r.out).toContain('regression: s');
    expect(r.out).not.toContain('stale: s');
    expect(r.code).toBe(1);
  });

  test('reports an entry with another fingerprint as stale and never as a regression', () => {
    const { root, first } = setup();
    const base = path.join(root, 'base.json');
    fs.writeFileSync(base, JSON.stringify(withEntry(first, { pass: true, pass_rate: 1, scenario_sha: '0123456789abcdef' })));
    const r = cli(root, '--out', path.join(root, 'o.json'), '--baseline', base);
    expect(r.out).toContain('stale: s');
    expect(r.out).not.toContain('regression: s');
    expect(r.code).toBe(0);
  });

  test('compares an entry that predates the field as before', () => {
    const { root, first } = setup();
    const base = path.join(root, 'base.json');
    const old = withEntry(first, { pass: true, pass_rate: 1 });
    for (const s of old.scenarios) delete s.scenario_sha;
    fs.writeFileSync(base, JSON.stringify(old));
    expect(cli(root, '--out', path.join(root, 'o.json'), '--baseline', base).out).toContain('regression: s');
  });
});
