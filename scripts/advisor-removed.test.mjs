// Claude Code turns the advisor off in January 2027 and the owner removed it on 2027-01-02. No text an
// agent follows may send it to that tool again. The eval option --advisor and the lessons in
// docs/memory keep the word, because old eval records still use it.
import { expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

for (const dir of ['skills', 'agents', '.claude/agents', 'templates', 'docs/guide', 'apps/docs/content']) {
  test(`no file under ${dir} mentions the advisor`, () => {
    const files = fs.readdirSync(path.join(ROOT, dir), { recursive: true }).filter((f) => /\.(?:md|json)$/.test(f));
    expect(files.length).toBeGreaterThan(0);
    expect(files.filter((f) => /\badvisor\b/i.test(fs.readFileSync(path.join(ROOT, dir, f), 'utf8')))).toEqual([]);
  });
}
