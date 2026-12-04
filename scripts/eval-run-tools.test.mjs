import { afterEach, describe, expect, test } from 'bun:test';
import path from 'node:path';
import { DEFAULT_ALLOWED, DISALLOWED, GATE, argLines, cleanupDirs, cwdOf, run, setup, stubLog } from './lib/eval-run-test-helpers.mjs';

afterEach(cleanupDirs);

describe('eval-run tool lists', () => {
  test('a scenario extra_allowed_tools list is appended to the default allowed list', () => {
    const ctx = setup([{ id: 'wider', prompt: 'ask', extra_allowed_tools: ['Bash(bun run build*)'], assertions: GATE }]);
    expect(run(ctx, '--out', path.join(ctx.root, 'o.json')).code).toBe(0);
    expect(stubLog(ctx)).toContain(argLines('--allowedTools', [DEFAULT_ALLOWED, ...['add', 'commit', 'status', 'diff', 'log', 'show', 'switch', 'branch', 'rev-parse']
      .map((sub) => `Bash(git -C ${cwdOf(ctx)} ${sub}*)`), 'Bash(bun run build*)'].join(','), '--disallowedTools', DISALLOWED));
  });

  test('a scenario that sets both allowed_tools and extra_allowed_tools is refused with exit 2', () => {
    const ctx = setup([{ id: 'both', prompt: 'ask', allowed_tools: ['Read'], extra_allowed_tools: ['Grep'], assertions: GATE }]);
    const r = run(ctx, '--out', path.join(ctx.root, 'o.json'));
    expect(r.code).toBe(2);
    expect(r.err).toContain('both.json: set allowed_tools or extra_allowed_tools, not both');
    expect(stubLog(ctx)).toBe('');
  });

  test('a blank extra_allowed_tools entry is refused with exit 2', () => {
    const ctx = setup([{ id: 'blank', prompt: 'ask', extra_allowed_tools: ['  '], assertions: GATE }]);
    const r = run(ctx, '--out', path.join(ctx.root, 'o.json'));
    expect(r.code).toBe(2);
    expect(r.err).toContain('blank.json: extra_allowed_tools must be a non-empty array of tool names');
    expect(stubLog(ctx)).toBe('');
  });
});
