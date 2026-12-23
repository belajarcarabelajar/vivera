// scripts/ci-targeted-eval.test.mjs
//
// The paid eval inside the targeted gate: which paths select it, that a selected eval
// which cannot run fails the gate unless waived, and the receipt a real run leaves.

import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, planChecks, runSuites } from './ci-targeted.mjs';
import { readReceipt } from './lib/gate-receipt.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'scripts', 'ci-targeted.mjs');
const selectsEval = (p) => planChecks([p], { sources: {} }).suites.some((s) => s.name === 'eval');
const isMermaidTheme = (p) => /^mermaid[^/]*\.json$/.test(p);

// Repository paths the installed skills reach through a symlink, so a fixture holds their text.
function skillLinkTargets(dir = path.join(ROOT, 'skills')) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) return skillLinkTargets(abs);
    if (!e.isSymbolicLink()) return [];
    const rel = path.relative(ROOT, path.resolve(dir, fs.readlinkSync(abs)));
    return [fs.statSync(abs).isDirectory() ? rel + '/x.md' : rel];
  });
}

describe('eval selection', () => {
  for (const p of ['VIVERA.md', 'templates/spec-template.md', 'examples/worked-example.md',
    '.claude/hooks/require-exit-code.mjs', '.claude/hooks/require-progress-meter.mjs']) {
    test(p + ' reaches the fixture through skills/vivera, so it selects the eval', () => {
      expect(selectsEval(p)).toBe(true);
    });
  }

  test('a path that never reaches a gate run does not select the eval', () => {
    for (const p of ['.claude/hooks/block-git-writes.mjs', 'snippets/a.md', 'evals/variants/a.json', 'evals/README.md', 'mermaid.config.json']) {
      expect({ p, eval: selectsEval(p) }).toEqual({ p, eval: false });
    }
  });

  test('every symlink target under skills/ selects the eval, except the mermaid themes', () => {
    const targets = skillLinkTargets();
    expect(targets).toContain('VIVERA.md');
    expect(targets.filter((p) => !isMermaidTheme(p) && !selectsEval(p))).toEqual([]);
  });
});

describe('a selected eval that does not run', () => {
  const EVAL = { name: 'eval', cmd: ['x'], requires: 'no/base.json' };
  const run = (suites, opts = {}) => {
    const out = [];
    const spawned = [];
    const spawn = (cmd) => { spawned.push(cmd[0]); return 0; };
    return { ...runSuites(suites, { root: ROOT, spawn, log: (l) => out.push(l), ...opts }), out: out.join('\n'), spawned };
  };

  test('without its baseline the gate exits 1 and says how to waive it', () => {
    const r = run([EVAL]);
    expect([r.code, r.results[0].status]).toEqual([1, 'SKIP']);
    expect(r.out).toContain('--waive-eval <reason>');
  });

  test('a waiver exits 0, starts nothing, and prints the reason in the table', () => {
    for (const requires of ['no/base.json', 'package.json']) {
      const r = run([{ ...EVAL, requires }], { waiveEval: 'wording only' });
      expect([r.code, r.spawned, r.results[0].status, r.results[0].reason]).toEqual([0, [], 'WAIVED', 'wording only']);
      expect(r.out.split('\n').at(-1)).toMatch(/^eval .*WAIVED \(wording only\)$/);
    }
  });

  test('a waiver covers the eval only: another red suite still exits 1', () => {
    const r = run([{ name: 'tests', cmd: ['t'] }, EVAL], { waiveEval: 'why', spawn: () => 1 });
    expect([r.code, r.results.map((x) => x.status)]).toEqual([1, ['FAIL', 'WAIVED']]);
  });

  test('a waiver without a selected eval changes nothing', () => {
    const r = run([{ name: 'tests', cmd: ['t'] }], { waiveEval: 'why' });
    expect([r.code, r.results.map((x) => x.status)]).toEqual([0, ['PASS']]);
  });

  test('the flag needs a non-empty reason', () => {
    expect(parseArgs(['--waive-eval', 'why']).waiveEval).toBe('why');
    for (const argv of [['--waive-eval'], ['--waive-eval', ''], ['--waive-eval', '  '], ['--waive-eval', '--plan']]) {
      expect(() => parseArgs(argv)).toThrow('--waive-eval needs a value');
    }
  });
});

describe('receipt of a real run', () => {
  const dirs = [];
  afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  const ALWAYS = ['check-file-size', 'check-copy-rules', 'check-secrets'];

  function repo(validator = 'process.exit(0);\n') {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-receipt-'));
    dirs.push(dir);
    const git = (...args) => {
      const r = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: dir, env, encoding: 'utf8' });
      if (r.status !== 0) throw new Error(r.stderr);
      return r.stdout.trim();
    };
    const put = (rel, text) => {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), text);
    };
    for (const s of ALWAYS) put('scripts/' + s + '.mjs', 'process.exit(0);\n');
    put('scripts/validate-skill.mjs', validator);
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-q', '-m', 'init');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    put('skills/demo/SKILL.md', '# demo\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'skill');
    const sha = git('rev-parse', 'HEAD');
    const gate = (...args) => spawnSync('bun', [CLI, '--root', dir, ...args], { env, encoding: 'utf8' });
    return { dir, sha, put, gate, receipt: () => readReceipt(dir, sha) };
  }

  test('--plan writes none; a waived green run writes code 0 with the waiver, a later red run replaces it', () => {
    const r = repo();
    expect([r.gate('--plan').status, r.receipt()]).toEqual([0, null]);
    expect(r.gate('--waive-eval', 'no baseline here').status).toBe(0);
    expect(r.receipt()).toMatchObject({
      sha: r.sha, base: 'origin/main', code: 0, dirty: false, source: 'local', waived: [{ suite: 'eval', reason: 'no baseline here' }],
    });
    expect(r.gate().status).toBe(1);
    expect(r.receipt()).toMatchObject({ code: 1, waived: [] });
  });

  test('an uncommitted file marks the receipt dirty', () => {
    const r = repo();
    r.put('docs/code-plan/note.md', 'x\n');
    expect(r.gate('--waive-eval', 'why').status).toBe(0);
    expect(r.receipt().dirty).toBe(true);
  });

  test('a file that appears while the suites run marks the receipt dirty too', () => {
    const r = repo("await Bun.write('docs/code-plan/late.md', 'x');\n");
    expect(r.gate('--waive-eval', 'why').status).toBe(0);
    expect(r.receipt().dirty).toBe(true);
  });

  test('a receipt that cannot be written warns and keeps the exit code', () => {
    const r = repo();
    fs.writeFileSync(path.join(r.dir, '.git', 'vivera-gate'), 'a file where the directory should be');
    const run = r.gate('--waive-eval', 'why');
    expect([run.status, run.stderr.includes('warning: gate receipt not written')]).toEqual([0, true]);
  });
});
