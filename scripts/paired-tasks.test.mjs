import { describe, expect, test } from 'bun:test';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The long tasks of the paired test: a task that the start state already passes, or that its own
// reference solution fails, would score both arms on noise.
const TASKS = join(import.meta.dir, '..', 'evals', 'paired');
const LIMIT_MS = 60_000;
const ids = readdirSync(TASKS).filter((name) => existsSync(join(TASKS, name, 'task.json'))).sort();
const unescapeXml = (text) => text.replace(/&(lt|gt|quot|apos|amp);/g, (_, name) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[name]);

// The names that ran and the names that passed, from the junit report: the console output of bun
// leaves out passing tests when it runs under an agent.
function runTests(dir, folder) {
  const files = readdirSync(join(dir, folder)).filter((name) => name.endsWith('.test.mjs')).map((name) => `./${folder}/${name}`);
  expect(files.length).toBeGreaterThan(0);
  const report = join(dir, `${folder}.xml`);
  const run = Bun.spawnSync([process.execPath, 'test', '--reporter=junit', `--reporter-outfile=${report}`, ...files], { cwd: dir, stdout: 'pipe', stderr: 'pipe' });
  const xml = existsSync(report) ? readFileSync(report, 'utf8') : '';
  const cases = [...xml.matchAll(/<testcase\b[^>]*?\sname="([^"]*)"[^>]*?(?:\/>|>([\s\S]*?)<\/testcase>)/g)]
    .map(([, name, body = '']) => ({ name: unescapeXml(name), ok: !/<(?:failure|error|skipped)\b/.test(body) }));
  return {
    exitCode: run.exitCode,
    ran: cases.map((c) => c.name).sort(),
    passed: new Set(cases.filter((c) => c.ok).map((c) => c.name)),
    output: run.stderr.toString(),
  };
}

function withProject(id, parts, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'paired-task-'));
  try {
    for (const part of parts) cpSync(join(TASKS, id, part), dir, { recursive: true });
    cpSync(join(TASKS, id, 'hidden'), join(dir, 'hidden'), { recursive: true });
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('there are at least six tasks', () => {
  expect(ids.length).toBeGreaterThanOrEqual(6);
});

describe.each(ids)('%s', (id) => {
  const task = JSON.parse(readFileSync(join(TASKS, id, 'task.json'), 'utf8'));
  const names = [...task.core, ...task.edge].sort();

  test('task.json has the agreed fields and a project without dependencies', () => {
    expect(Object.keys(task).sort()).toEqual(['core', 'edge', 'id', 'prompt', 'summary']);
    expect(task.id).toBe(id);
    for (const text of [task.summary, task.prompt, ...names]) expect(text.trim()).not.toBe('');
    expect(new Set(names).size).toBe(names.length);
    expect(names.length).toBeGreaterThanOrEqual(10);
    expect(names.length).toBeLessThanOrEqual(16);
    const pkg = JSON.parse(readFileSync(join(TASKS, id, 'start', 'package.json'), 'utf8'));
    expect(pkg.dependencies ?? pkg.devDependencies).toBeUndefined();
    expect(existsSync(join(TASKS, id, 'start', 'README.md'))).toBe(true);
  });

  test('the prompt does not mention the hidden tests', () => {
    expect(task.prompt).not.toMatch(/hidden/i);
  });

  test('the start state passes its own tests and fails a core and an edge test', () => {
    withProject(id, ['start'], (dir) => {
      const own = runTests(dir, 'test');
      expect(own.exitCode, own.output).toBe(0);
      const { passed } = runTests(dir, 'hidden');
      expect(task.core.filter((name) => !passed.has(name))).not.toEqual([]);
      expect(task.edge.filter((name) => !passed.has(name))).not.toEqual([]);
    });
  }, LIMIT_MS);

  test('the reference solution passes every listed test and its own tests', () => {
    withProject(id, ['start', 'solution'], (dir) => {
      const own = runTests(dir, 'test');
      expect(own.exitCode, own.output).toBe(0);
      const hidden = runTests(dir, 'hidden');
      expect(hidden.exitCode, hidden.output).toBe(0);
      expect(hidden.ran).toEqual(names);
      expect(names.filter((name) => !hidden.passed.has(name))).toEqual([]);
    });
  }, LIMIT_MS);
});
