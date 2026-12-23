// scripts/review-rounds.test.mjs
//
// The reviewer reads its own role file and the author reads vivera-ship, so a different number of
// review rounds in one of them ends the loop early on one side only.

import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dir, '..');
const FILES = [
  'agents/roles/reviewer.md',
  '.claude/agents/staid.md',
  'REVIEW.md',
  'skills/vivera-ship/SKILL.md',
  'skills/vivera-ship/references/02-pr-delivery.md',
];
const WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5 };
// "one fix round", "3 rounds by default", and the "round ≤ 3" edge label of the ship diagram.
const STATED = /\b(\d+|one|two|three|four|five) (?:fix rounds?\b|rounds? by default)|\bround ≤ (\d+)/gi;

const defaultRounds = (text) =>
  [...text.matchAll(STATED)].map((m) => WORDS[(m[1] ?? m[2]).toLowerCase()] ?? Number(m[1] ?? m[2]));

describe('default number of review rounds', () => {
  const stated = Object.fromEntries(
    FILES.map((f) => [f, defaultRounds(fs.readFileSync(path.join(ROOT, f), 'utf8'))]),
  );

  for (const f of FILES) {
    test(`${f} states it`, () => expect(stated[f].length).toBeGreaterThan(0));
  }

  test('every file states the same number', () => {
    const wanted = stated['skills/vivera-ship/references/02-pr-delivery.md'][0];
    expect(stated).toEqual(Object.fromEntries(FILES.map((f) => [f, stated[f].map(() => wanted)])));
  });
});
