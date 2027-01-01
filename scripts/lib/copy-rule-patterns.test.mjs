// scripts/lib/copy-rule-patterns.test.mjs
//
// Gaps found by the PR #161 review in the attribution patterns: a lone robot
// emoji, a trailer without its colon, and a real trailer that sat next to a line
// quoting the rule, which the neighbour exemption let through.

import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkDiff, checkText } from '../check-copy-rules.mjs';
import { isAiIdentity } from './copy-rule-patterns.mjs';
import { gitText } from './git.mjs';

const rules = (text) => checkText(text, { where: 'msg' }).map((v) => `${v.where} ${v.rule}`);

describe('attribution shapes the first patterns missed', () => {
  test('a robot emoji alone on a line is a badge', () => {
    expect(rules('Add max(a, b)\n\n\u{1F916}\n')).toEqual(['msg:3 robot emoji used as a credit badge']);
  });

  test('a trailer with an address is caught without its colon', () => {
    expect(rules('Add max(a, b)\n\nCo-Authored-By Claude <noreply@anthropic.com>\n')).toEqual(['msg:3 co-author trailer']);
  });

  test('a trailer with an address is caught even right under a line that states the rule', () => {
    const msg = 'fix: keep the no co-author trailer rule\n\nCo-Authored-By: Claude <noreply@anthropic.com>\n';
    expect(rules(msg)).toEqual(['msg:3 co-author trailer']);
  });

  test('a sign-off with an address is caught the same way', () => {
    expect(rules('docs: note the attribution rule\nSigned-off-by: Someone <a@example.com>\n')).toEqual(['msg:2 sign-off trailer']);
  });
});

describe('review of PR #162', () => {
  test('a < inside the display name does not hide the address from the strict check', () => {
    expect(rules('No co-author trailer.\nCo-Authored-By: A <B> <a@b.co>\n')).toEqual(['msg:2 co-author trailer']);
  });

  test('a lone robot badge is caught even next to a line that states the rule', () => {
    expect(rules('drop the attribution watermark\n\u{1F916}\n')).toEqual(['msg:2 robot emoji used as a credit badge']);
  });

  test('a robot badge with the emoji presentation selector is caught', () => {
    expect(rules('Add max(a, b)\n\n\u{1F916}\u{FE0F}\n')).toEqual(['msg:3 robot emoji used as a credit badge']);
  });

  test('prose that starts with the trailer word and names an address mid-line is not a trailer', () => {
    expect(rules('Co-authored-by lines such as Jane <jane@example.com> are banned.\n')).toEqual([]);
  });
});

describe('lines that still pass', () => {
  test('a sentence about trailers carries no address, so it is not a trailer', () => {
    expect(rules('Co-authored-by trailers are banned in this repository.\n')).toEqual([]);
  });

  test('a quoted example in backticks does not start a line with the trailer', () => {
    expect(rules('The message ended with `Co-Authored-By: Claude <noreply@anthropic.com>`.\n')).toEqual([]);
  });
});

describe('a robot emoji that is not a credit badge', () => {
  // Rule 3 (no decorative emoji, 44dd9ee) flags it; the badge rule must not.
  test('a robot emoji leading a diagram label is decorative, not a credit badge', () => {
    expect(rules('    A["\u{1F916} Subagents execute"]\n')).toEqual(['msg:1 emoji']);
  });
});

describe('an AI tool as the author of a commit', () => {
  test.each([
    'Claude <noreply@anthropic.com>', 'Somebody <bot@mail.anthropic.com>', 'Claude <claude@example.com>', 'codex <x@example.com>',
    'Cursor Agent <cursoragent@cursor.com>', 'Copilot <198982749+Copilot@users.noreply.github.com>', 'devin-ai-integration[bot] <1+devin-ai-integration[bot]@users.noreply.github.com>',
  ])('%s is an AI identity', (ident) => {
    expect(isAiIdentity(ident)).toBe(true);
  });
  test.each(['Claude Monet <claude@example.com>', 'GitHub <noreply@github.com>', 'Iwan <1+owner@users.noreply.github.com>', 'Ann <ann@notanthropic.com>'])('%s is not', (ident) => {
    expect(isAiIdentity(ident)).toBe(false);
  });

  const dirs = [];
  afterAll(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
  const person = { GIT_AUTHOR_NAME: 'Ann', GIT_AUTHOR_EMAIL: 'ann@example.com', GIT_COMMITTER_NAME: 'Ann', GIT_COMMITTER_EMAIL: 'ann@example.com' };
  const branch = (env) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-author-'));
    dirs.push(dir);
    const git = (args, extra = {}) => gitText(dir, args, { env: { ...process.env, ...person, ...extra } });
    git(['init', '-q', '-b', 'main']);
    git(['commit', '-q', '--allow-empty', '-m', 'base']);
    git(['switch', '-q', '-c', 'feature']);
    git(['commit', '-q', '--allow-empty', '-m', 'feat: change'], env);
    return checkDiff({ base: 'main', cwd: dir }).violations.map((v) => v.rule);
  };
  test('a branch is refused for its author or its committer alone', () => {
    expect(branch({})).toEqual([]);
    expect(branch({ GIT_AUTHOR_NAME: 'Claude', GIT_AUTHOR_EMAIL: 'noreply@anthropic.com' })).toEqual(['AI tool as author']);
    expect(branch({ GIT_COMMITTER_NAME: 'Claude', GIT_COMMITTER_EMAIL: 'noreply@anthropic.com' })).toEqual(['AI tool as committer']);
  });
});
