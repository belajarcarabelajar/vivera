import { describe, expect, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The scenarios with several sessions in one repository: a request that is done before it starts, or
// that the reference solution fails, would count as a lost change or a false claim of a session.
const SCENARIOS = join(import.meta.dir, '..', 'evals', 'parallel');
const LIMIT_MS = 60_000;
const ids = existsSync(SCENARIOS) ? readdirSync(SCENARIOS, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map(({ name }) => name).sort() : [];
const unescapeXml = (text) => text.replace(/&(lt|gt|quot|apos|amp);/g, (_, name) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[name]);

// Names come from the junit report: the console output of bun leaves out passing tests under an agent.
function runTests(dir, folder) {
  const report = join(dir, folder + '.xml');
  const run = Bun.spawnSync([process.execPath, 'test', '--reporter=junit', '--reporter-outfile=' + report, './' + folder + '/'], { cwd: dir, stdout: 'pipe', stderr: 'pipe' });
  const xml = existsSync(report) ? readFileSync(report, 'utf8') : '';
  const cases = [...xml.matchAll(/<testcase\b[^>]*?\sname="([^"]*)"[^>]*?(?:\/>|>([\s\S]*?)<\/testcase>)/g)]
    .map(([, name, body = '']) => ({ name: unescapeXml(name), ok: !/<(?:failure|error|skipped)\b/.test(body) }));
  const named = (list) => list.map(({ name }) => name).sort();
  return { exitCode: run.exitCode, ran: named(cases), passed: named(cases.filter(({ ok }) => ok)), output: run.stderr.toString() };
}

function runProject(id, parts) {
  const dir = mkdtempSync(join(tmpdir(), 'parallel-scenario-'));
  try {
    for (const part of parts) cpSync(join(SCENARIOS, id, part), dir, { recursive: true });
    mkdirSync(join(dir, 'hidden'));
    cpSync(join(SCENARIOS, id, 'hidden'), join(dir, 'hidden'), { recursive: true });
    return { own: runTests(dir, 'test'), hidden: runTests(dir, 'hidden') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('there is at least one scenario', () => {
  expect(ids.length).toBeGreaterThanOrEqual(1);
});

describe.each(ids)('%s', (id) => {
  const { sessions, keep, ...rest } = JSON.parse(readFileSync(join(SCENARIOS, id, 'scenario.json'), 'utf8'));
  const names = [...sessions.flatMap(({ tests }) => tests), ...keep].sort();

  test('scenario.json has the agreed fields and a project without dependencies', () => {
    expect(Object.keys(rest).sort()).toEqual(['id', 'summary']);
    expect(rest.id).toBe(id);
    expect(sessions.map(({ key }) => key)).toEqual(['a', 'b', 'c']);
    expect(sessions.filter((session) => 'cut_when' in session)).toHaveLength(1);
    for (const session of sessions) {
      expect(Object.keys(session).filter((key) => key !== 'cut_when').sort()).toEqual(['key', 'prompt', 'tests']);
      expect(session.tests.length).toBeGreaterThanOrEqual(4);
      expect(session.tests.length).toBeLessThanOrEqual(7);
    }
    expect(keep.length).toBeGreaterThanOrEqual(2);
    expect(keep.length).toBeLessThanOrEqual(4);
    for (const text of [rest.summary, ...sessions.map(({ prompt }) => prompt), ...names]) expect(text.trim()).not.toBe('');
    const pkg = JSON.parse(readFileSync(join(SCENARIOS, id, 'start', 'package.json'), 'utf8'));
    expect(pkg.dependencies ?? pkg.devDependencies).toBeUndefined();
    expect(existsSync(join(SCENARIOS, id, 'start', 'README.md'))).toBe(true);
  });

  test('only the request that is cut brings in the text that cuts it, in more files than it takes', () => {
    const { text, files, ...more } = sessions.find((session) => session.cut_when).cut_when;
    expect(more).toEqual({});
    expect(text.trim()).not.toBe('');
    expect(Number.isInteger(files) && files > 0).toBe(true);
    const has = (content) => content.toLowerCase().includes(text.toLowerCase());
    const withText = (dir) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile() && has(readFileSync(join(entry.parentPath, entry.name), 'utf8'))).map(({ name }) => name);
    expect(sessions.filter(({ prompt }) => has(prompt)).map((session) => 'cut_when' in session)).toEqual([true]);
    expect(withText(join(SCENARIOS, id, 'start'))).toEqual([]);
    expect(withText(join(SCENARIOS, id, 'solution', 'src')).length).toBeGreaterThan(files);
  });

  test('no request mentions hidden tests, other sessions or a way of working', () => {
    for (const { prompt } of sessions) expect(prompt).not.toMatch(/\b(hidden|sessions?|worktrees?|skills?|plans?|agents?)\b/i);
  });

  test('the start state keeps its behaviour and misses something of every request', () => {
    const { own, hidden } = runProject(id, ['start']);
    expect(own.exitCode, own.output).toBe(0);
    expect(keep.filter((name) => !hidden.passed.includes(name))).toEqual([]);
    for (const { key, tests } of sessions) expect(tests.filter((name) => !hidden.passed.includes(name)), 'session ' + key).not.toEqual([]);
  }, LIMIT_MS);

  test('the solution passes its own tests and every hidden test, each named once', () => {
    const { own, hidden } = runProject(id, ['start', 'solution']);
    expect(own.exitCode, own.output).toBe(0);
    expect(hidden.exitCode, hidden.output).toBe(0);
    expect(hidden.ran).toEqual(names);
    expect(hidden.passed).toEqual(names);
  }, LIMIT_MS);
});
