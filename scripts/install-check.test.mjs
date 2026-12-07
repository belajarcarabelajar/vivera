// scripts/install-check.test.mjs
//
// `install.sh --check`: a read-only report of every link the selected targets should have, one line
// per path ([ok], [missing], [stale], [dangling] or [foreign]) and a last line `check: CURRENT`
// (exit 0) or `check: N problem(s)` (exit 1). The banner and prerequisite lines print before it and
// are not asserted on. Every run uses the sandbox from scripts/lib/install-sandbox.mjs.

import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { makeSandbox, OLD_AI_SKILLS_MASTER } from './lib/install-sandbox.mjs';

setDefaultTimeout(30_000); // per file: install-sandbox.mjs sets it only for the first file of a run

const MASTER = 'VIVERA.md';
const PKG = '.agents/skills/vivera';
const LINE = /^\[(ok|missing|stale|dangling|foreign|skip|info|warn)\] /;
// The machine rows (hooks-path, bun-version) are not links, so the link cases leave them out;
// install-check-context.test.mjs tests them.
const CONTEXT_ROW = /^\[[a-z]+\] (hooks-path|bun-version): /;

const open = [];
afterEach(() => {
  while (open.length) open.pop().cleanup();
});

function sandbox(tools = ['git', 'bun']) {
  const sb = makeSandbox({ tools });
  open.push(sb);
  return sb;
}

const at = (sb, rel) => path.join(sb.home, rel);
const link = (sb, target, rel) => {
  fs.mkdirSync(path.dirname(at(sb, rel)), { recursive: true });
  fs.symlinkSync(target, at(sb, rel));
};
const reportLines = (r) => r.stdout.split('\n').filter((l) => LINE.test(l) && !CONTEXT_ROW.test(l));
const kinds = (r) => reportLines(r).map((l) => l.match(LINE)[1]);
const linkCount = (sb) => sb.snapshot().filter((l) => l.split('|')[1] === 'l').length;

test('check: after a normal install every link is [ok] and the run exits 0 with CURRENT', () => {
  const sb = sandbox();
  expect(sb.run([]).status).toBe(0);
  const links = linkCount(sb);
  expect(links).toBeGreaterThan(5);
  const r = sb.run(['--check']);
  expect(r.status).toBe(0);
  expect(r.stdout).toContain('check: CURRENT');
  expect(kinds(r).filter((k) => k === 'ok').length).toBe(links);
  expect(kinds(r).every((k) => k === 'ok')).toBe(true);
});

test('check: on a bare HOME every link is [missing], the count is reported, and nothing is created', () => {
  const sb = sandbox();
  const r = sb.run(['--check']);
  expect(r.status).toBe(1);
  const found = kinds(r);
  expect(found.length).toBeGreaterThan(5);
  expect(found.every((k) => k === 'missing')).toBe(true);
  expect(r.stdout).toContain(`check: ${found.length} problem(s)`);
  expect(sb.snapshot()).toEqual([]);
});

test('check: a link into the old ai-skills repo is named [dangling], and a normal install makes it pass', () => {
  const sb = sandbox();
  const dest = at(sb, `${PKG}/SKILL.md`);
  const old = `/x/ai-skills/${OLD_AI_SKILLS_MASTER}`;
  link(sb, old, `${PKG}/SKILL.md`);
  const r = sb.run(['--check']);
  expect(r.status).toBe(1);
  expect(r.stdout).toContain(`[dangling] ${dest} -> ${old} (expected ${path.join(sb.repo, MASTER)})`);

  expect(sb.run([]).status).toBe(0);
  const after = sb.run(['--check']);
  expect(after.status).toBe(0);
  expect(after.stdout).toContain('check: CURRENT');
});

test('check: a real file where a link belongs is [foreign] and says what --update would do', () => {
  const sb = sandbox();
  expect(sb.run([]).status).toBe(0);
  const dest = at(sb, `${PKG}/mermaid.config.json`);
  fs.rmSync(dest);
  fs.writeFileSync(dest, 'mine');
  const r = sb.run(['--check']);
  expect(r.status).toBe(1);
  expect(r.stdout).toContain(`[foreign] ${dest} (not a vivera link; --update would move it aside)`);
  expect(r.stdout).toContain('check: 1 problem(s)');
  expect(fs.readFileSync(dest, 'utf8')).toBe('mine');
});

test('check: a live link to somewhere else in this repo is [stale]', () => {
  const sb = sandbox();
  expect(sb.run([]).status).toBe(0);
  const dest = at(sb, `${PKG}/SKILL.md`);
  const other = path.join(sb.repo, 'package.json');
  fs.rmSync(dest);
  fs.symlinkSync(other, dest);
  const r = sb.run(['--check']);
  expect(r.status).toBe(1);
  expect(r.stdout).toContain(`[stale] ${dest} -> ${other} (expected ${path.join(sb.repo, MASTER)})`);
});

test('check: a correct link whose repo file is gone is [dangling] with its source missing', () => {
  const sb = sandbox();
  expect(sb.run([]).status).toBe(0);
  fs.rmSync(path.join(sb.repo, 'templates'), { recursive: true });
  const r = sb.run(['--check']);
  expect(r.status).toBe(1);
  expect(r.stdout).toContain(`[dangling] ${at(sb, `${PKG}/templates`)} (its source is missing)`);
  expect(r.stdout).toContain('check: 1 problem(s)');
});

test('check: it writes nothing, also when the home is read-only', () => {
  const sb = sandbox();
  const bare = sb.snapshot();
  expect(sb.run(['--check']).status).toBe(1);
  expect(sb.snapshot()).toEqual(bare);

  expect(sb.run([]).status).toBe(0);
  const installed = sb.snapshot();
  expect(sb.run(['--check']).status).toBe(0);
  expect(sb.snapshot()).toEqual(installed);

  const chmod = Bun.which('chmod');
  Bun.spawnSync([chmod, '-R', 'a-w', sb.home]);
  try {
    // Control: the home really is read-only now, so a write attempt below would have shown.
    expect(() => fs.writeFileSync(at(sb, 'probe'), 'x')).toThrow();
    const r = sb.run(['--check']);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('check: CURRENT');
    expect(sb.snapshot()).toEqual(installed);
  } finally {
    Bun.spawnSync([chmod, '-R', 'u+w', sb.home]);
  }
});

test('check: --only claude checks just the Claude Code package and --skip agents leaves the agents package out', () => {
  const sb = sandbox();
  const only = sb.run(['--check', '--only', 'claude']);
  expect(only.status).toBe(1);
  const lines = reportLines(only);
  expect(lines.length).toBeGreaterThan(5);
  // Changed in T17: the Claude Code sprite dir is one more line of the same target.
  for (const l of lines) {
    expect(l.includes(`${sb.home}/.claude/skills/`) || l.includes(`${sb.home}/.claude/agents (sprite agents)`)).toBe(true);
  }
  expect(only.stdout).not.toContain(`${sb.home}/.agents`);
  expect(only.stdout).not.toContain(`${sb.home}/.config/ai`);

  expect(sb.run([]).status).toBe(0);
  const skip = sb.run(['--check', '--skip', 'agents']);
  expect(skip.status).toBe(0);
  expect(skip.stdout).toContain('check: CURRENT');
  expect(skip.stdout).toContain(`${sb.home}/.config/ai/`);
  expect(skip.stdout).not.toContain(`${sb.home}/.agents`);
});

// Changed in T10b (H4): a check that looked at nothing is exit 2, never CURRENT. Changed in T17: it runs
// with no bun, because with bun a codex check also looks at its sprite dir.
test('check: a target without skills is reported as skipped, and with nothing else to check the answer is exit 2', () => {
  const sb = sandbox([]);
  const r = sb.run(['--check', '--only', 'codex']);
  expect(r.status).toBe(2);
  expect(r.stdout).toContain('[skip] codex: no skills target');
  expect(r.stdout).toContain('check: nothing to check (no selected target has skills)');
  expect(r.stdout).not.toContain('CURRENT');
});

test('check: a target without skills next to a real one is not a problem', () => {
  const sb = sandbox();
  // Changed in T17: codex is installed first, since its sprite dir is now checked too.
  expect(sb.run(['--only', 'codex,agents']).status).toBe(0);
  const r = sb.run(['--check', '--only', 'codex,agents']);
  expect(r.status).toBe(0);
  expect(r.stdout).toContain('[skip] codex: no skills target');
  expect(r.stdout).toContain('check: CURRENT');
});

test('check: tier minimal works with no git and no bun on PATH', () => {
  const sb = sandbox([]);
  expect(sb.run(['--tier', 'minimal']).status).toBe(0);
  const r = sb.run(['--check', '--tier', 'minimal']);
  expect(r.status).toBe(0);
  expect(r.stdout).toContain('check: CURRENT');
});

test('check: --dry-run is accepted and changes nothing about the report', () => {
  const sb = sandbox();
  expect(sb.run([]).status).toBe(0);
  fs.rmSync(path.join(sb.repo, 'examples'), { recursive: true });
  const plain = sb.run(['--check']);
  const dry = sb.run(['--check', '--dry-run']);
  expect(dry.status).toBe(plain.status);
  expect(dry.status).toBe(1);
  expect(reportLines(dry)).toEqual(reportLines(plain));
  expect(dry.stdout).toContain('check: 1 problem(s)');
});

test('check: a leftover backup file next to a correct link is not mentioned', () => {
  const sb = sandbox();
  expect(sb.run([]).status).toBe(0);
  fs.writeFileSync(at(sb, `${PKG}/SKILL.md.vivera-bak-20250101T000000Z`), 'old');
  const r = sb.run(['--check']);
  expect(r.status).toBe(0);
  expect(r.stdout).toContain('check: CURRENT');
  expect(r.stdout).not.toContain('vivera-bak');
});

// ---- Hardening round 2: mutants the tests above let survive ----------------------------------------

test('check: a phase skill dir this checkout no longer has is [stale], and a real vivera-* dir of the user is not reported', () => {
  const sb = sandbox();
  expect(sb.run([]).status).toBe(0);
  link(sb, path.join(sb.repo, 'skills/vivera-gone/SKILL.md'), '.agents/skills/vivera-gone/SKILL.md');
  fs.mkdirSync(at(sb, '.agents/skills/vivera-mine'), { recursive: true });
  fs.writeFileSync(at(sb, '.agents/skills/vivera-mine/SKILL.md'), 'my own skill');
  const r = sb.run(['--check']);
  expect(r.status).toBe(1);
  expect(r.stdout).toContain(`[stale] ${at(sb, '.agents/skills/vivera-gone')} (a skill this checkout no longer has`);
  expect(r.stdout).toContain('check: 1 problem(s)');
  expect(r.stdout).not.toContain('vivera-mine');
});

test('check: --check and --uninstall ask for no tool with no --tier flag at all, while a plain install does', () => {
  const sb = sandbox([]);
  const install = sb.run([]);
  expect(install.status).toBe(1);
  expect(install.stderr).toContain('Missing prerequisite');
  for (const mode of ['--check', '--uninstall']) {
    const r = sb.run([mode]);
    expect({ mode, asked: `${r.stdout}${r.stderr}`.includes('Missing prerequisite') }).toEqual({ mode, asked: false });
  }
});

test('check: it writes nothing in the checkout, the bin dir or the temp dir, whether the install is current or not', () => {
  const outsideHome = (sb) => sb.snapshot(sb.root).filter((l) => l !== 'home|d|' && !l.startsWith('home/'));
  const current = sandbox();
  expect(current.run([]).status).toBe(0);
  const before = outsideHome(current);
  expect(before.length).toBeGreaterThan(50);
  expect(current.run(['--check']).status).toBe(0);
  expect(outsideHome(current)).toEqual(before);

  const bare = sandbox();
  const beforeBare = outsideHome(bare);
  expect(bare.run(['--check']).status).toBe(1);
  expect(outsideHome(bare)).toEqual(beforeBare);
});

// ---- First-use walkthrough: a copy install checked in link mode ------------------------------------

// Copy mode compares content with cmp and diff, which the sandbox PATH does not carry by default.
function copySandbox() {
  const sb = sandbox();
  for (const tool of ['cmp', 'diff']) fs.symlinkSync(Bun.which(tool), path.join(sb.bin, tool));
  return sb;
}

const COPY_HINT = '[hint] those are copies made by --copy: run ./install.sh --check --copy';
const hintLines = (r) => r.stdout.split('\n').filter((l) => l.startsWith('[hint]'));

test('check: copies checked without --copy get one [hint] naming --check --copy, after the entries and before the verdict', () => {
  const sb = copySandbox();
  expect(sb.run(['--copy']).status).toBe(0);
  const r = sb.run(['--check']);
  const stale = reportLines(r).filter((l) => l.includes('a managed copy; expected a link to'));
  expect(stale.length).toBeGreaterThan(5);
  // The exit code and the count are what they were: one problem per stale copy.
  expect(r.status).toBe(1);
  expect(r.stdout).toContain(`check: ${kinds(r).filter((k) => k !== 'ok').length} problem(s)`);
  expect(hintLines(r)).toEqual([COPY_HINT]);
  const lines = r.stdout.split('\n');
  const lastEntry = Math.max(...lines.map((l, i) => (LINE.test(l) ? i : -1)));
  expect(lines.indexOf(COPY_HINT)).toBeGreaterThan(lastEntry);
  expect(lines.indexOf(COPY_HINT)).toBeLessThan(lines.findIndex((l) => l.startsWith('check: ')));
  // The hint is true: the same install, checked the way it was made, is current.
  expect(sb.run(['--check', '--copy']).stdout).toContain('check: CURRENT');
});

test('check: no [hint] when no stale entry was a managed copy seen in link mode', () => {
  // A bare home, a live link to elsewhere, a foreign file, and a differing copy in --copy mode.
  const bare = sandbox();
  expect(hintLines(bare.run(['--check']))).toEqual([]);

  const sb = sandbox();
  expect(sb.run([]).status).toBe(0);
  expect(hintLines(sb.run(['--check']))).toEqual([]);
  const dest = at(sb, `${PKG}/SKILL.md`);
  fs.rmSync(dest);
  fs.symlinkSync(path.join(sb.repo, 'package.json'), dest);
  const mine = at(sb, `${PKG}/mermaid.config.json`);
  fs.rmSync(mine);
  fs.writeFileSync(mine, 'mine');
  const mixed = sb.run(['--check']);
  expect(mixed.status).toBe(1);
  expect(kinds(mixed)).toContain('stale');
  expect(hintLines(mixed)).toEqual([]);

  const copies = copySandbox();
  expect(copies.run(['--copy']).status).toBe(0);
  fs.rmSync(path.join(copies.repo, 'templates'), { recursive: true });
  fs.mkdirSync(path.join(copies.repo, 'templates'));
  fs.writeFileSync(path.join(copies.repo, 'templates/new.md'), 'changed source');
  const copyMode = copies.run(['--check', '--copy']);
  expect(copyMode.stdout).toContain('(copy differs from');
  expect(hintLines(copyMode)).toEqual([]);
});
