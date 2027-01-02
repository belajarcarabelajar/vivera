import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { extractFrontmatter, parseUltraPlanYaml, validatePlan } from './ultra-plan-runner.mjs';
import { consumersOf } from './lib/js-consumers.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLANS_DIR = path.join(ROOT, 'docs', 'code-plan', 'plans');

// The regression these lock.
//
// The first version of scripts/backfill-plan-impacts.mjs reported a file as
// having no consumer because its regex stripped `.mjs` from the stem and then
// required the closing quote immediately, so `from './plan-publish-frontmatter.mjs'`
// never matched. 83 of 127 tasks came back as the "checked, nothing found"
// sentinel. Every plan still VALIDATED, because a sentinel is a legal entry: the
// gate passed while most entries said nothing. That is the failure mode this
// whole key was built to avoid, reproduced inside the tool that fills it in.
//
// So the assertions below are about the SHAPE of the entries, not merely that
// the key exists.

const plans = () => (fs.existsSync(PLANS_DIR)
  ? fs.readdirSync(PLANS_DIR).filter((f) => f.endsWith('.md')).sort()
  : []);

test('every task in every local plan declares at least one impact', {
  skip: plans().length === 0
    ? 'docs/code-plan/plans is absent: it is gitignored machine-local storage, so a fresh clone carries none'
    : false,
}, () => {
  const warned = [];
  for (const f of plans()) {
    const { frontmatter } = extractFrontmatter(fs.readFileSync(path.join(PLANS_DIR, f), 'utf8'));
    const { warnings } = validatePlan(parseUltraPlanYaml(frontmatter), null);
    for (const w of warnings.filter((x) => /declare no impacts/.test(x))) warned.push(`${f}: ${w}`);
  }
  assert.deepEqual(warned, [], `these plans still leave tasks without an impact claim:\n${warned.join('\n')}`);
});

test('an impact entry that names a module names a REAL consumer of it', () => {
  // The assertion that would have caught the `.mjs` bug directly: every entry
  // claiming N consumers must have at least N importable files, not zero. A
  // claim is a snapshot from when the plan was written, so a consumer added
  // later must not fail an old plan; only an over-claim does.
  if (plans().length === 0) return;
  const lying = [];
  for (const f of plans()) {
    const { frontmatter } = extractFrontmatter(fs.readFileSync(path.join(PLANS_DIR, f), 'utf8'));
    for (const t of parseUltraPlanYaml(frontmatter).tasks) {
      for (const entry of t.impacts ?? []) {
        const m = /^(scripts\/[^ ]+?) - (\d+) consumer/.exec(entry);
        if (!m) continue;
        const claimed = Number(m[2]);
        if (claimed === 0) continue; // an explicit zero is a different claim
        const found = consumersOf(ROOT, m[1], allJsFiles()).length;
        if (found < claimed) lying.push(`${f} ${t.id}: claims ${claimed} consumer(s) of ${m[1]}, found ${found}`);
      }
    }
  }
  assert.deepEqual(lying, [], `consumer counts that do not survive a re-scan:\n${lying.join('\n')}`);
});

test('a backfilled entry is flow-style and its evidence names something checkable', () => {
  if (plans().length === 0) return;
  const weak = [];
  for (const f of plans()) {
    const { frontmatter } = extractFrontmatter(fs.readFileSync(path.join(PLANS_DIR, f), 'utf8'));
    for (const t of parseUltraPlanYaml(frontmatter).tasks) {
      for (const entry of t.impacts ?? []) {
        // Evidence is whatever runnable command the author cited. This deliberately
      // does NOT whitelist tools: an earlier version accepted `rg -n` only and
      // then `bun` only, and each time it rejected legitimate entries citing
      // `bun test …` and `snipset snippet expand`. A tool whitelist in a linter
      // is how the linter starts rejecting correct work.
      //
      // The shape is: a surface, an ASCII ` - ` separator, then the evidence.
      const parts = entry.split(' - ');
      const hasEvidence = parts.length >= 2 && parts[0].trim() !== '' && parts.slice(1).join(' - ').trim().length >= 8;
        if (!hasEvidence) weak.push(`${f} ${t.id}: ${entry.slice(0, 80)}`);
        // The separator is an ASCII hyphen, NOT an em dash: the format is
        // documented in the plan template that way, and an em dash would put a
        // U+2014 into a string the validator prints when a claim is rejected.
        if (entry.includes('—')) weak.push(`${f} ${t.id}: em dash in an impact entry: ${entry.slice(0, 60)}`);
      }
    }
  }
  assert.deepEqual(weak.slice(0, 5), [], `entries with no checkable evidence:\n${weak.join('\n')}`);
});

test('the sentinel is honest about what it checked', () => {
  if (plans().length === 0) return;
  const bad = [];
  for (const f of plans()) {
    const { frontmatter } = extractFrontmatter(fs.readFileSync(path.join(PLANS_DIR, f), 'utf8'));
    for (const t of parseUltraPlanYaml(frontmatter).tasks) {
      for (const entry of t.impacts ?? []) {
        if (!entry.startsWith('none:')) continue;
        // "none" without a command is the same false pass as an empty list.
        if (!/none: \S/.test(entry)) bad.push(`${f} ${t.id}: ${entry.slice(0, 80)}`);
      }
    }
  }
  assert.deepEqual(bad, [], `sentinels that name no command:\n${bad.join('\n')}`);
});

test('the backfill script is idempotent: a second run finds nothing to do', () => {
  // Idempotency is what makes it safe to point at a directory someone else is
  // also editing. A script that appends a second `impacts:` line on every run
  // would be a corruption tool.
  if (plans().length === 0) return;
  const script = path.join(ROOT, 'scripts', 'backfill-plan-impacts.mjs');
  const before = plans().map((f) => fs.readFileSync(path.join(PLANS_DIR, f), 'utf8'));
  const r = fs.existsSync(script)
    ? spawnSync('bun', [script, '--dry-run'], { cwd: ROOT, encoding: 'utf8' })
    : null;
  if (!r) return; // the script is deletable; its absence must not fail the suite
  assert.match(r.stdout + r.stderr, /0 task\(s\) across 0 plan\(s\) would change/,
    `a second dry run must find nothing to do, got:\n${r.stdout}${r.stderr}`);
  const after = plans().map((f) => fs.readFileSync(path.join(PLANS_DIR, f), 'utf8'));
  assert.deepEqual(after, before, 'a dry run must not touch a file');
});

// A copy of scripts/ with one plan, so the script never sees this machine's own plans. The plan
// touches a pipe: the scan stops there, after it read the plan, until the pipe is closed.
function copyWithPlan(body, touched = 'scripts/x.mjs') {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'backfill-lock-'));
  try {
    fs.cpSync(path.join(ROOT, 'scripts'), path.join(root, 'scripts'), { recursive: true });
    const plan = path.join(root, 'docs', 'code-plan', 'plans', 'p.md');
    fs.mkdirSync(path.dirname(plan), { recursive: true });
    fs.writeFileSync(plan, [
      '---', 'schema: ultra-plan/v1', 'plan_id: p', 'status: Approved', 'tasks:', '  - id: T1', '    depends_on: []',
      `    files: { create: [], modify: ["${touched}"], test: [] }`, '---', '', '### Task T1: work', '', '- [ ] Step 1: run it', '',
    ].join('\n'));
    const state = path.join(root, 'state');
    // `during` is a shell command that runs in the middle of the scan.
    const run = (during) => spawnSync('sh', ['-c',
      'mkfifo scripts/pipe.mjs; (exec 3> scripts/pipe.mjs; eval "$DURING") & "$BUN" scripts/backfill-plan-impacts.mjs; code=$?; wait; exit $code',
    ], { cwd: root, encoding: 'utf8', timeout: 60000, env: { ...process.env, BUN: process.execPath, DURING: during, VIVERA_CLOSEOUT_STATE: state } });
    body({ root, plan, state, run });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('a tick made while the repository is scanned is kept, and the plan is named', () => copyWithPlan(({ plan, run }) => {
  const ticked = fs.readFileSync(plan, 'utf8').replace('- [ ]', '- [x]');
  const r = run("sed 's/- \\[ \\]/- [x]/' docs/code-plan/plans/p.md > edited && mv edited docs/code-plan/plans/p.md");
  assert.equal(fs.readFileSync(plan, 'utf8'), ticked, r.stdout + r.stderr);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /p\.md: changed during the scan.*run the command again/);
  assert.match(r.stdout, /0 task\(s\) across 0 plan\(s\) changed/);
}));

test('a plan that did not change is written, under the lock that plan ticks use', () => copyWithPlan(({ plan, state, run }) => {
  const r = run(':');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(fs.readFileSync(plan, 'utf8'), /^    impacts: \[/m);
  assert.ok(fs.existsSync(path.join(state, 'plan-files.lock')), 'the plan was written without the lock');
}));

test('only a file that imports exactly the touched file counts as its consumer', () => copyWithPlan(({ root, plan, run }) => {
  const files = {
    'x.mjs': '', 'ax.mjs': '', 'sub/x.mjs': '',
    'from.mjs': "import { a } from './x.mjs';",
    'effect.mjs': "import './x.mjs';",
    'sub/dynamic.mjs': "await import('../x.mjs');",
    'require.cjs': "require('./x.mjs');",
    // Not consumers of app/x.mjs: a longer name that ends the same, and the same name elsewhere.
    'longer.mjs': "import { a } from './ax.mjs';",
    'sub/same.mjs': "import { a } from './x.mjs';",
  };
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, 'app', name)), { recursive: true });
    fs.writeFileSync(path.join(root, 'app', name), text);
  }
  const r = run(':');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const [impact] = parseUltraPlanYaml(extractFrontmatter(fs.readFileSync(plan, 'utf8')).frontmatter).tasks[0].impacts;
  assert.match(impact, /^app\/x\.mjs - 4 consumer\(s\): app\//);
}, 'app/x.mjs'));

function allJsFiles() {
  const out = [];
  const walk = (dir, rel = '') => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === '.git') continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(dir, e.name), r);
      else if (/\.[cm]?js$/.test(e.name)) out.push(r);
    }
  };
  walk(ROOT);
  return out;
}