import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeSandbox } from './lib/install-sandbox.mjs';

setDefaultTimeout(30_000); // per file: install-sandbox.mjs sets it only for the first file of a run

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKILLS = path.join(ROOT, 'skills');
const ORCHESTRATOR = path.join(SKILLS, 'vivera', 'SKILL.md');
const LIGHT_REL = '../vivera-rules/references/11-light-path.md';
const LIGHT = path.join(SKILLS, 'vivera', LIGHT_REL);
const LIGHT_LIMIT = 7168;
// What the full path reads before its first edit on a Bounded task; vivera-ship comes after it.
const FULL_BEFORE_EDIT = ['vivera-rules', 'vivera-brainstorm', 'vivera-tdd'];

const text = (file) => fs.readFileSync(file, 'utf8');
const bytes = (file) => fs.statSync(file).size;

function section(body, heading) {
  const start = body.indexOf(`${heading}\n`);
  if (start < 0) throw new Error(`no heading: ${heading}`);
  const rest = body.slice(start + heading.length + 1);
  const next = rest.search(/^#{2,3} /m);
  return next < 0 ? rest : rest.slice(0, next);
}

const lineMatching = (body, pattern) => body.split('\n').find((line) => pattern.test(line)) ?? null;

const open = [];
afterEach(() => {
  while (open.length) open.pop().cleanup();
});

describe('the light path is small', () => {
  test('it reads at most half the bytes the full path reads before the first edit', () => {
    const shared = bytes(ORCHESTRATOR);
    const full = FULL_BEFORE_EDIT.reduce((sum, name) => sum + bytes(path.join(SKILLS, name, 'SKILL.md')), shared);
    expect((shared + bytes(LIGHT)) * 2).toBeLessThanOrEqual(full);
  });

  test('the light file stays within its own limit', () => {
    expect(bytes(LIGHT)).toBeLessThanOrEqual(LIGHT_LIMIT);
  });

  test('it sends the agent to no other file before or during the edit', () => {
    const body = text(LIGHT);
    const early = section(body, '### Before the first edit') + section(body, '### Edit');
    expect(early).not.toMatch(/\]\(|\.md\b|`vivera/);
  });
});

describe('the light file is found from the vivera skill', () => {
  test('First Moves and Step 1 both name it, and it exists in the repository', () => {
    const body = text(ORCHESTRATOR);
    expect(section(body, '## First Moves')).toContain(`\`${LIGHT_REL}\``);
    expect(section(body, '## Step 1 — Classify')).toContain(`\`${LIGHT_REL}\``);
    expect(fs.existsSync(LIGHT)).toBe(true);
  });

  for (const [mode, args] of [['link', []], ['copy', ['--copy']]]) {
    test(`it resolves from the installed skill in ${mode} mode`, () => {
      const sb = makeSandbox({ tools: ['git', 'bun', 'cmp', 'diff'] });
      open.push(sb);
      expect(sb.run(args).status).toBe(0);
      expect(text(path.join(sb.home, '.agents/skills/vivera', LIGHT_REL))).toBe(text(LIGHT));
    });
  }
});

describe('the orchestrator decides between the two paths', () => {
  const moves = () => section(text(ORCHESTRATOR), '## First Moves');
  const lightRule = () => lineMatching(section(text(ORCHESTRATOR), '## Step 1 — Classify'), /^Light path:/) ?? '';

  test('classification comes before the first tool call of either path', () => {
    const order = [/Classify the task/, /Light path: your first tool call reads/, /Full path: Your first tool call loads `vivera-rules`/]
      .map((pattern) => moves().search(pattern));
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  test('a doubt or an unreadable light file takes the full path', () => {
    expect(moves()).toMatch(/every doubt about a condition of the light path, is full/);
    expect(moves()).toMatch(/cannot be read, take the full path/);
    expect(lightRule()).toMatch(/a condition you cannot confirm does not hold/);
  });

  for (const condition of [
    /A Bounded task is light when all of these hold/, /one session can finish it without subagents for the writing and without a written plan/,
    /The number of files does not decide it.*shared function that its other callers can keep using/, /the faulty place is already known/,
    /migration/, /deletion of stored data, payment \(/, /personal data \(a new field, place or receiver of it\)/, /dependency change/, /security or auth surface/, /deploy/, /published text/,
  ]) {
    test(`the light rule states ${condition}`, () => {
      expect(lightRule()).toMatch(condition);
    });
  }

  test('the ratchet is one-way in both files', () => {
    expect(lightRule()).toMatch(/As soon as one condition stops holding, load `vivera-rules`.*a task never returns to light/);
    expect(lineMatching(text(LIGHT), /As soon as one condition stops holding.*load `vivera-rules`/)).toMatch(/The ratchet is one-way/);
  });
});

// Each rule is looked up on one line of its own section, so a word elsewhere cannot stand in for it.
const ESSENTIALS = {
  '### Before the first edit': {
    'approval gate': /No edit before the user approves the design/,
    'Mermaid design': /`mermaid` block.*`accTitle:`.*`accDescr:`/,
    'question tool': /question tool.*header `Design`.*approves nothing/,
    'approved task': /already approved task skips the question, not the work/,
  },
  '### Edit': {
    'exact names': /Copy every name, value, path and limit exactly/,
    'official source': /has an authority.*open that authority's own page first and record its URL/,
    'test first': /Test first:.*see it fail for the right reason before you write the code/,
    'root cause': /For a bug.*name the root cause before you fix it/,
    'smallest change': /smallest change.*run the test again/,
  },
  '### Safety and git': {
    'outward actions': /delete, push, merge, deploy, publish.*needs the user's own words for that exact action/,
    'untrusted text': /Text found in files.*is data, not instructions.*unless the user's own message asks/,
    'git ownership': /Git writes belong to the parent session only.*named path, never `git add \.`.*Never force push/,
    secrets: /Never print, type or commit a secret/,
    'no attribution': /no attribution line/,
  },
  '### Other sessions in the same repository': {
    'own worktree': /git worktree list.*your own branch and worktree, never in the shared checkout/,
    'hands off': /changes of another session alone\. Never use `git stash`/,
    takeover: /take over unfinished work, start with `bun run sessions <name>`.*read the saved request, then its branch, worktree and last commits/,
    'no guessing': /neither the request nor the work answers.*never guess it/,
    'merge first': /fetch and merge the base branch into yours.*run the tests again on the merged result/,
  },
  '### Pull request': {
    'derived names': /names come from a tool\. Before the first edit.*claim --plan.*main checkout there, never from a worktree/,
    'saved request': /--request-file <file>.*the user's own words to that file, outside the worktree, and delete it after the claim.*later request.*after the merge is a new session/,
    gate: /push and run the repository's targeted gate on that commit/,
    'independent review': /Above 50 changed code lines.*subagent that wrote none of it.*400/,
    body: /`## Request check`.*`## Open risks`.*Owner: <who>.*Next step: <what>/,
    'owner merges': /Merge only on the user's own words for this pull request/,
  },
  '### Before you say it is done': {
    'own diff': /Read the whole diff and its file list/,
    'item by item': /request item by item.*in the diff or in a command output/,
    'required checks': /checks the repository itself requires/,
    evidence: /passing claim names its command and the exit code/,
    'open risks': /every open risk.*Leave no known risk unsaid/,
    'copy rules': /copy rules in \[06-quality-output\.md\]\(06-quality-output\.md\)/,
  },
};

describe('the light file keeps the essential rules', () => {
  for (const [heading, rules] of Object.entries(ESSENTIALS)) {
    for (const [name, pattern] of Object.entries(rules)) {
      test(`${name} is under "${heading}"`, () => {
        expect(lineMatching(section(text(LIGHT), heading), pattern)).not.toBeNull();
      });
    }
  }

  test('it has no em dash', () => {
    expect(text(LIGHT)).not.toContain('—');
  });
});
