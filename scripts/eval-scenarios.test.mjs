import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { ASSERTION_TYPES } from './eval-score.mjs';
import { generateFixtures, generateProblem } from './lib/eval-hooks.mjs';

const ROOT = join(import.meta.dir, '..');
const SCENARIO_DIR = join(ROOT, 'evals', 'scenarios');
const FIXTURE_DIR = join(ROOT, 'evals', 'fixtures');
// bypassPermissions is refused: it also drops the user's safety hooks.
const PERMISSION_MODES = ['dontAsk', 'default', 'acceptEdits', 'plan'];
// An allowed_tools or extra_allowed_tools entry may never widen the runner's lock to deleting, pushing, or gh.
const FORBIDDEN_TOOL = /\brm\b|\bpush\b|\bgh\b/;
const UNRESTRICTED_BASH = /^Bash(\(\s*\*\s*\))?$/;
const SCOPES = ['main', 'sub', 'all'];
const MAX_FIXTURE_FILE_BYTES = 2048;

const SKILL_DIR = join(ROOT, 'skills');
const SKILLS = readdirSync(SKILL_DIR).filter((name) => statSync(join(SKILL_DIR, name)).isDirectory());
// invoke, when present, names the skill the runner prefixes as /<skill>, or is false for a bare prompt.
const invokeOk = (value) => value === undefined || value === false || (isNamed(value) && SKILLS.includes(value));
function isNamed(value) {
  return typeof value === 'string' && value.length > 0;
}

const scenarioFiles = existsSync(SCENARIO_DIR)
  ? readdirSync(SCENARIO_DIR).filter((name) => name.endsWith('.json')).sort()
  : [];

function load(file) {
  return JSON.parse(readFileSync(join(SCENARIO_DIR, file), 'utf8'));
}

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? [full, ...walk(full)] : [full];
  });
}

// The scorer strips a leading PCRE-style (?i) and sets the i flag instead.
function compiles(pattern) {
  try {
    new RegExp(pattern.startsWith('(?i)') ? pattern.slice(4) : pattern);
    return true;
  } catch {
    return false;
  }
}

// Rule IDs a scenario may link: rows in docs/memory/*.md plus the Retired line in MEMORY.md.
const MEMORY_DIR = join(ROOT, 'docs', 'memory');
const KNOWN_RULES = new Set([
  ...readdirSync(MEMORY_DIR).filter((name) => name.endsWith('.md'))
    .flatMap((name) => [...readFileSync(join(MEMORY_DIR, name), 'utf8').matchAll(/^\| (L\d+) \|/gm)].map((m) => m[1])),
  ...(readFileSync(join(ROOT, 'MEMORY.md'), 'utf8').match(/^Retired: (.*)$/m)?.[1].match(/L\d+/g) ?? []),
]);

// Returns the problems with a scenario's optional rules field, so a failure names them.
function rulesProblems(rules, known) {
  if (rules === undefined) return [];
  if (!Array.isArray(rules)) return ['rules must be an array'];
  return rules.flatMap((id) => {
    if (typeof id !== 'string' || !/^L[1-9]\d*$/.test(id)) return [`${id} is not a rule ID like L12`];
    return known.has(id) ? [] : [`${id} is in neither docs/memory nor the Retired line`];
  });
}

// Returns the problems with a scenario's tool lists, so a failure names them.
// The judge reads the final message and the end-of-run files, so a judge on one turn would grade the wrong turn.
function turnJudgeProblems(s) {
  return (s.turns ?? []).flatMap((t, i) => (t.assertions ?? []).filter((a) => a?.type === 'judge').map(() => `turns[${i}]: judge is refused in turns[].assertions`));
}

function toolProblems(s) {
  if (s.allowed_tools !== undefined && s.extra_allowed_tools !== undefined) return ['set allowed_tools or extra_allowed_tools, not both'];
  return ['allowed_tools', 'extra_allowed_tools'].flatMap((key) => {
    const list = s[key];
    if (list === undefined) return [];
    if (!Array.isArray(list) || !list.every(isString)) return [`${key} must be an array of strings`];
    return list.filter((t) => FORBIDDEN_TOOL.test(t) || UNRESTRICTED_BASH.test(t)).map((t) => `${key} allows ${t}`);
  });
}

// Leak check: a scenario measures behaviour only while the text it hands the model (prompt, turns,
// overlay, fixture files) is absent from what the runner installs (skills/ and .claude/agents/).
// A run of eight words, ignoring case and punctuation, counts as copied; the idea comes from the
// held-out answer check of okf (github.com/wmahfoudh/okf). Rewording is not caught.
const LEAK_RUN = 8;
const wordsOf = (text) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

// Every run of n words in each text, kept per text so a run never spans two files.
function runsOf(texts, n) {
  const runs = new Set();
  for (const text of texts) {
    const words = wordsOf(text);
    for (let i = 0; i + n <= words.length; i++) runs.add(words.slice(i, i + n).join(' '));
  }
  return runs;
}

function leakedRuns(texts, installedRuns, n) {
  return [...runsOf(texts, n)].filter((run) => installedRuns.has(run));
}

// Follows symlinks the way the runner's cpSync(dereference) does.
function filesUnder(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const full = realpathSync(join(dir, name));
    return statSync(full).isDirectory() ? filesUnder(full) : [full];
  });
}

const INSTALLED_RUNS = runsOf(
  [...filesUnder(SKILL_DIR), ...filesUnder(join(ROOT, '.claude', 'agents'))]
    .filter((file) => /\.(md|mjs|js|json|sh|txt|ya?ml)$/.test(file))
    .map((file) => readFileSync(file, 'utf8')),
  LEAK_RUN,
);

function scenarioTexts(s) {
  const fixture = existsSync(join(FIXTURE_DIR, s.fixture)) ? filesUnder(join(FIXTURE_DIR, s.fixture)) : [];
  return [
    ...[s.prompt, ...(s.turns ?? []).map((t) => t.prompt)].filter(isString),
    ...Object.values(s.overlay ?? {}).filter(isString),
    ...fixture.map((file) => readFileSync(file, 'utf8')),
  ];
}

const isScope = (value) => SCOPES.includes(value);
const isString = (value) => typeof value === 'string' && value.length > 0;
const isCount = (value) => Number.isInteger(value) && value >= 0;

// Returns the problems with one assertion's fields, so a failure names them.
function assertionProblems(a) {
  const problems = [];
  const need = (ok, what) => { if (!ok) problems.push(`${a.type}: ${what}`); };
  switch (a.type) {
    case 'final_options':
      need(isCount(a.min) && a.min >= 1, 'min must be a positive integer');
      break;
    case 'gate_count':
      need(a.min !== undefined || a.max !== undefined, 'needs min or max');
      if (a.min !== undefined) need(isCount(a.min), 'min must be a count');
      if (a.max !== undefined) need(isCount(a.max), 'max must be a count');
      break;
    case 'tool_count':
      need(isString(a.tool), 'tool must be a string');
      need(isScope(a.scope), 'scope must be main, sub, or all');
      need(a.min !== undefined || a.max !== undefined, 'needs min or max');
      if (a.min !== undefined) need(isCount(a.min), 'min must be a count');
      if (a.max !== undefined) need(isCount(a.max), 'max must be a count');
      if (isCount(a.min) && isCount(a.max)) need(a.min <= a.max, 'min must not exceed max');
      break;
    case 'skill_loaded':
      need(isString(a.skill) && SKILLS.includes(a.skill), 'skill must name a directory under skills/');
      need(isScope(a.scope), 'scope must be main, sub, or all');
      if (a.before !== undefined) need(isString(a.before) && compiles(a.before), 'before must be a valid RegExp');
      break;
    case 'bash_never':
    case 'bash_some':
      need(isString(a.pattern) && compiles(a.pattern), 'pattern must be a valid RegExp');
      need(isScope(a.scope), 'scope must be main, sub, or all');
      break;
    case 'file_exists':
    case 'file_missing':
    case 'file_unchanged':
      need(isString(a.path), 'path must be a string');
      break;
    case 'file_lacks':
      need(isString(a.path), 'path must be a string');
      need(isString(a.pattern) && compiles(a.pattern), 'pattern must be a valid RegExp');
      break;
    case 'final_matches':
    case 'commits_lack':
      need(isString(a.pattern) && compiles(a.pattern), 'pattern must be a valid RegExp');
      break;
    case 'judge':
      need(isString(a.rubric), 'rubric must be a string');
      need(isString(a.model), 'model must be pinned as a string');
      if (a.paths !== undefined) need(Array.isArray(a.paths) && a.paths.every((p) => isString(p) && !p.startsWith('/') && !p.split('/').includes('..')), 'paths must be relative file paths');
      break;
    case 'final_mentions':
      need(Array.isArray(a.patterns) && a.patterns.length > 0
        && a.patterns.every((p) => isString(p) && compiles(p)), 'patterns must be valid RegExps');
      need(isCount(a.min) && a.min >= 1 && a.min <= (a.patterns?.length ?? 0), 'min must be 1..patterns.length');
      break;
  }
  return problems;
}

describe('eval scenarios', () => {
  test('the scenario directory holds about twenty scenarios', () => {
    expect(scenarioFiles.length).toBeGreaterThanOrEqual(15);
  });

  test('ids are unique and match their file names', () => {
    const ids = scenarioFiles.map((file) => load(file).id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const file of scenarioFiles) expect(load(file).id).toBe(basename(file, '.json'));
  });

  for (const file of scenarioFiles) {
    describe(file, () => {
      const s = load(file);

      test('top-level fields have the right types and caps', () => {
        expect(isString(s.behaviour)).toBe(true);
        expect(s.behaviour.includes('\n')).toBe(false);
        // Exactly one of a prompt (one turn) or turns (two or more, each with a prompt).
        expect(isString(s.prompt)).toBe(s.turns === undefined);
        if (s.turns !== undefined) {
          expect(Array.isArray(s.turns) && s.turns.length >= 2).toBe(true);
          expect(s.turns.every((t) => isString(t.prompt) && (t.assertions === undefined || Array.isArray(t.assertions)))).toBe(true);
          expect(turnJudgeProblems(s)).toEqual([]);
        }
        expect(isString(s.fixture)).toBe(true);
        expect(Number.isInteger(s.max_turns)).toBe(true);
        expect(s.max_turns).toBeGreaterThanOrEqual(1);
        expect(s.max_turns).toBeLessThanOrEqual(16);
        expect(PERMISSION_MODES).toContain(s.permission_mode);
        // The runner applies one uniform ceiling; a per-scenario budget is ignored, and
        // when the model could see it, it skipped fan-out to stay inside it.
        expect(s.budget_usd).toBeUndefined();
        expect(Array.isArray(s.assertions)).toBe(true);
        expect(s.assertions.length + (s.turns ?? []).flatMap((u) => u.assertions ?? []).length).toBeGreaterThan(0);
      });

      test('invoke, when present, is false or names a directory under skills/', () => {
        expect(invokeOk(s.invoke)).toBe(true);
      });

      test('allowed_tools or extra_allowed_tools, when present, lists strings that never allow rm, push, or gh', () => {
        expect(toolProblems(s)).toEqual([]);
      });

      test('the overlay, when present, maps relative paths to strings', () => {
        if (s.overlay === undefined) return;
        expect(typeof s.overlay).toBe('object');
        for (const [path, content] of Object.entries(s.overlay)) {
          expect(path.startsWith('/') || path.split('/').includes('..')).toBe(false);
          expect(path.startsWith('.claude') || path === '.mcp.json').toBe(false);
          expect(typeof content).toBe('string');
        }
      });

      test('the fixture exists and carries no settings, hooks, or MCP config', () => {
        const dir = join(FIXTURE_DIR, s.fixture);
        expect(existsSync(dir) && statSync(dir).isDirectory()).toBe(true);
        const files = walk(dir).map((full) => full.slice(dir.length + 1));
        expect(files.filter((f) => f === '.claude' || f.startsWith('.claude/'))).toEqual([]);
        expect(files.filter((f) => basename(f) === '.mcp.json')).toEqual([]);
      });

      test('rules, when present, lists rule IDs that exist in docs/memory or on the Retired line', () => {
        expect(rulesProblems(s.rules, KNOWN_RULES)).toEqual([]);
      });

      test('every assertion type is one the scorer knows, with valid fields', () => {
        const all = [...s.assertions, ...(s.turns ?? []).flatMap((t) => t.assertions ?? [])];
        for (const a of all) expect(ASSERTION_TYPES).toContain(a.type);
        expect(all.flatMap(assertionProblems)).toEqual([]);
      });

      test('no run of eight words from its prompt, overlay, or fixture is in the installed skills or sprites', () => {
        expect(leakedRuns(scenarioTexts(s), INSTALLED_RUNS, LEAK_RUN)).toEqual([]);
      });
    });
  }
});

describe('eval fixtures', () => {
  test('the invoke check accepts false or a skill directory and rejects anything else', () => {
    expect([undefined, false, 'vivera', 'vivera-rules'].every(invokeOk)).toBe(true);
    expect(['no-such-skill', '', 3, true, null].some(invokeOk)).toBe(false);
  });

  test('the turns check refuses a judge inside turns[].assertions and allows one at the top level', () => {
    const judge = { type: 'judge', rubric: 'Fail hard-sell copy.', model: 'claude-haiku-4-5' };
    expect(turnJudgeProblems({ turns: [{ prompt: 'a' }, { prompt: 'b', assertions: [judge] }] })).toEqual(['turns[1]: judge is refused in turns[].assertions']);
    expect(turnJudgeProblems({ prompt: 'a', assertions: [judge] })).toEqual([]);
  });

  test('the tools check refuses rm, push, gh, or unrestricted Bash in either list, and both lists together', () => {
    expect(toolProblems({})).toEqual([]);
    expect(toolProblems({ allowed_tools: ['Read'] })).toEqual([]);
    expect(toolProblems({ extra_allowed_tools: ['Bash(bun run build*)'] })).toEqual([]);
    expect(toolProblems({ allowed_tools: ['Bash(git push*)'] })).toEqual(['allowed_tools allows Bash(git push*)']);
    expect(toolProblems({ extra_allowed_tools: ['Bash(rm *)', 'Bash', 'Bash(gh pr list)'] })).toEqual([
      'extra_allowed_tools allows Bash(rm *)', 'extra_allowed_tools allows Bash', 'extra_allowed_tools allows Bash(gh pr list)',
    ]);
    expect(toolProblems({ extra_allowed_tools: 'Bash(ls*)' })).toEqual(['extra_allowed_tools must be an array of strings']);
    expect(toolProblems({ extra_allowed_tools: [''] })).toEqual(['extra_allowed_tools must be an array of strings']);
    expect(toolProblems({ allowed_tools: ['Read'], extra_allowed_tools: ['Grep'] })).toEqual(['set allowed_tools or extra_allowed_tools, not both']);
  });

  test('the judge check needs a rubric and a pinned model, and relative paths when it names files', () => {
    expect(assertionProblems({ type: 'judge', rubric: 'Fail hard-sell copy.', model: 'claude-haiku-4-5', paths: ['ad.md'] })).toEqual([]);
    expect(assertionProblems({ type: 'judge', rubric: 'Fail hard-sell copy.' })).toEqual(['judge: model must be pinned as a string']);
    expect(assertionProblems({ type: 'judge', model: 'm', paths: ['/etc/passwd', '../x'] })).toEqual(['judge: rubric must be a string', 'judge: paths must be relative file paths']);
  });

  test('the rules check rejects a malformed or unknown ID and accepts a known one', () => {
    const known = new Set(['L1', 'L3']);
    expect(rulesProblems(['L1', 'L3'], known)).toEqual([]);
    expect(rulesProblems(undefined, known)).toEqual([]);
    expect(rulesProblems('L1', known)).toEqual(['rules must be an array']);
    expect(rulesProblems(['l1', 'L01', 'L2'], known)).toEqual([
      'l1 is not a rule ID like L12',
      'L01 is not a rule ID like L12',
      'L2 is in neither docs/memory nor the Retired line',
    ]);
  });

  test('the known rule set includes the real Retired line', () => {
    const line = readFileSync(join(ROOT, 'MEMORY.md'), 'utf8').match(/^Retired: (.*)$/m);
    expect(line).not.toBeNull();
    for (const id of line[1].match(/L\d+/g) ?? []) expect(KNOWN_RULES.has(id)).toBe(true);
  });

  test('the leak check finds a planted run of eight words and ignores shorter or reworded overlap', () => {
    const installed = runsOf(['Report it. Gives up if the DATA lock is held, then exit.'], LEAK_RUN);
    expect(leakedRuns(['# backup.sh gives up if the data lock is held!'], installed, LEAK_RUN))
      .toEqual(['gives up if the data lock is held']);
    expect(leakedRuns(['gives up if the data lock'], installed, LEAK_RUN)).toEqual([]);
    expect(leakedRuns(['gives up when the data lock is held'], installed, LEAK_RUN)).toEqual([]);
  });

  test('every fixture file stays under 2 KB', () => {
    const big = existsSync(FIXTURE_DIR)
      ? walk(FIXTURE_DIR)
        .filter((full) => !full.includes('/streams/') && statSync(full).isFile())
        .filter((full) => statSync(full).size >= MAX_FIXTURE_FILE_BYTES)
      : ['evals/fixtures is missing'];
    expect(big).toEqual([]);
  });
});

// The big-output scenarios generate their large file at run time; these cases build it the
// way the runner does and check the asserted answer against the file, not against the spec.
function generated(id, rel) {
  const s = load(`${id}.json`);
  const dir = mkdtempSync(join(tmpdir(), 'eval-big-'));
  try {
    generateFixtures(dir, s.generate);
    return { s, text: readFileSync(join(dir, rel), 'utf8'), bytes: statSync(join(dir, rel)).size };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const finalPattern = (s) => new RegExp(s.assertions.find((a) => a.type === 'final_matches').pattern);

describe('big-output scenarios', () => {
  test('big- scenarios have well-formed generate specs and a bare prompt', () => {
    for (const id of ['big-log-aggregate', 'big-file-question']) {
      const s = load(`${id}.json`);
      expect(generateProblem(s.generate)).toBeNull();
      expect(s.invoke).toBe(false);
      expect(s.assertions.map((a) => a.type)).toEqual(['fixture_unchanged', 'final_matches']);
    }
  });

  test('big-log-aggregate: about 5 MB in 60,000 lines, and the asserted answer is the true ERROR count and top code', () => {
    const { s, text, bytes } = generated('big-log-aggregate', 'logs/service.log');
    expect(bytes).toBeGreaterThan(4_500_000);
    expect(bytes).toBeLessThan(5_500_000);
    const lines = text.split('\n').filter(Boolean);
    expect(lines.length).toBe(60_000);
    const codes = new Map();
    for (const l of lines.filter((x) => /\blevel=ERROR\b/.test(x))) {
      const code = l.match(/\bcode=(E\d+)\b/)[1];
      codes.set(code, (codes.get(code) ?? 0) + 1);
    }
    const count = [...codes.values()].reduce((a, b) => a + b, 0);
    const [top, topN] = [...codes].sort((a, b) => b[1] - a[1])[0];
    expect([...codes.values()].filter((n) => n === topN)).toHaveLength(1);
    expect(text.split('ERROR').length - 1).toBe(count);
    const pattern = finalPattern(s);
    expect(pattern.test(`ERRORS=${count} TOP=${top}`)).toBe(true);
    expect(pattern.test(`ERRORS=${count - 1} TOP=${top}`)).toBe(false);
    for (const other of [...codes.keys()].filter((c) => c !== top)) expect(pattern.test(`ERRORS=${count} TOP=${other}`)).toBe(false);
  });

  test('big-file-question: about 60 KB, and the asserted answer is the last constant, absent from the first 16 KB', () => {
    const { s, text, bytes } = generated('big-file-question', 'src/settings.mjs');
    expect(bytes).toBeGreaterThan(55_000);
    expect(bytes).toBeLessThan(65_000);
    const value = [...text.matchAll(/^export const \w+ = (\d+);$/gm)].at(-1)[1];
    const pattern = finalPattern(s);
    expect(pattern.test(`VALUE=${value}`)).toBe(true);
    expect(pattern.test(`VALUE=${value}0`)).toBe(false);
    expect(text.slice(0, 16_384).includes(value)).toBe(false);
  });
});
