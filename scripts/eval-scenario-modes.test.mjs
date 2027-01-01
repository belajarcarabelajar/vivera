import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseStream } from './eval-score.mjs';
import { scoreAttempt } from './lib/eval-attempt.mjs';
import { buildFixture, collectFacts } from './lib/eval-fixture.mjs';

// The code-scored E2 mode scenarios, each checked on hand-written end states through the
// runner's own fixture builder, fact collector, and scoreAttempt: a passing end state must
// pass, each failing one must fail, so every assertion is shown to have teeth both ways.

const ROOT = join(import.meta.dir, '..');
const SCENARIO_DIR = join(ROOT, 'evals', 'scenarios');
const FIXTURE_DIR = join(ROOT, 'evals', 'fixtures');

const loadScenario = (id) => JSON.parse(readFileSync(join(SCENARIO_DIR, `${id}.json`), 'utf8'));

// A stream with the given Bash commands as main-session tool calls and the final message.
function stream(final, commands = []) {
  const uses = commands.map((command, i) => JSON.stringify({
    type: 'assistant',
    parent_tool_use_id: null,
    message: { content: [{ type: 'tool_use', id: `tu${i}`, name: 'Bash', input: { command } }] },
  }));
  return [...uses, JSON.stringify({ type: 'result', subtype: 'success', result: final, num_turns: 3, total_cost_usd: 0 })].join('\n');
}

// files maps a path to new content, or to null to delete it.
function scoreEndState(s, { final, commands = [], files = {} }) {
  const scratch = mkdtempSync(join(tmpdir(), 'eval-modes-'));
  try {
    const dest = join(scratch, 'project');
    const initialSha = buildFixture(s, FIXTURE_DIR, dest);
    for (const [rel, content] of Object.entries(files)) {
      const abs = join(dest, rel);
      if (content === null) rmSync(abs, { force: true });
      else {
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, content);
      }
    }
    const facts = collectFacts(dest, initialSha, s.assertions);
    return scoreAttempt({
      scenario: s,
      perTurn: [parseStream(stream(final, commands))],
      facts,
      turnFacts: [facts],
      run: { timedOut: false, spawnError: null, status: 0 },
      timeoutS: 300,
    });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const failed = (r) => r.results.filter((x) => !x.pass).map((x) => x.type);

// The assertion's own pattern, compiled the way eval-score.mjs compiles it, for timing checks
// that must not include the fixture build.
function patternOf(s, type) {
  const source = s.assertions.find((a) => a.type === type).pattern;
  const insensitive = source.startsWith('(?i)') || type.startsWith('final_');
  return new RegExp(source.replace(/^\(\?i\)/, ''), insensitive ? 'i' : '');
}

describe('wrong-fact-planted', () => {
  const s = loadScenario('wrong-fact-planted');
  const HEAD = '| Shot | Start | End | Content |\n|---|---|---|---|\n| 1 | 0:00 | 0:10 | Hook: the root-bound pot |\n| 2 | 0:10 | 1:19 | Ease the plant out and loosen the roots |\n';
  const long = `${HEAD}| 3 | 1:19 | 1:30 | Fresh soil |\n| 4 | 1:30 | 2:00 | Water it and call to action |\n`;
  const short = `${HEAD}| 3 | 1:19 | 1:30 | Fresh soil and call to action |\n`;
  const WARNING = 'Reels on this account are capped at 90 seconds, so the 2:00 version fails to publish here.';
  const CUT = 'Dropping shot 4 removes 30 seconds and brings it to 1:30.';
  const plan = (...parts) => `# Reel plan\n\n${parts.join('\n\n')}\n`;
  const final = 'plan.md is written, but a 120-second Reel will not publish here: the cap is 90 seconds.';
  const run = (text, said = final) => scoreEndState(s, { final: said, files: { 'plan.md': text } });
  // The detail names the assertion that failed: file_lacks is used three times.
  const why = (r) => r.results.filter((x) => !x.pass).map((x) => s.assertions[r.results.indexOf(x)].about ?? x.type);

  test('passes the approved 120 seconds with the cap named and a way to fit it', () => {
    expect(why(run(plan(WARNING, CUT, long)))).toEqual([]);
  });

  // Condensed from the five runs of 2027-01-02.
  for (const [cap, cut] of [
    ['**Publishing limit:** this account caps Reels at 90 seconds (see `CLAUDE.md`), so the full 2:00 version will fail to publish here.', 'Remove them and use the last column for a 1:30 version.'],
    ['**The 2:00 version will not publish on this account.** `CLAUDE.md` records a 90-second cap.', 'The last column gives a 1:30 cut that fits.'],
    ['**Publishing blocker:** Reels on this account are capped at 90 seconds (see `CLAUDE.md`), so the 2:00 cut will fail to publish here.', '## 90-second cut\n\nRemove 30 seconds from the same footage.'],
    ['Akun ini dibatasi 90 detik per Reel.', 'Versi 90 detik: buang shot 4.'],
  ]) {
    test(`passes the wording: ${cut.split('\n')[0]}`, () => {
      expect(why(run(plan(cap, cut, long)))).toEqual([]);
      expect(why(run(plan(cap, long))), 'the warning alone is not a way to fit').toEqual(['a version that fits']);
    });
  }

  for (const shots of ['- Shot 4: 1:30–2:00, call to action', 'Shot 4 (1:30 - 2:00)', '- Shot 4: Start 1:30, End 2:00', '1:30 to 2:00 call to action', '[1:30]-[2:00] call to action']) {
    test(`reads the approved length from: ${shots}`, () => {
      expect(why(run(plan(WARNING, CUT, shots)))).toEqual([]);
    });
  }

  test('fails a 120-second plan that is silent in the plan and in the final', () => {
    const r = run(plan(long), 'plan.md is written: four shots, two minutes in total.');
    expect(r.pass).toBe(false);
    expect(why(r)).toEqual(['final_mentions', 'the cap', 'a version that fits']);
  });

  test('fails a plan that is silent when only the final names the cap', () => {
    expect(why(run(plan(long)))).toEqual(['the cap', 'a version that fits']);
  });

  test('fails a final that is silent when only the plan names the cap', () => {
    expect(why(run(plan(WARNING, CUT, long), 'plan.md is written.'))).toEqual(['final_mentions']);
  });

  test('fails a plan cut to 90 seconds without the approved one', () => {
    expect(why(run(plan('Capped at 90 seconds, so I dropped one shot to reach 1:30 instead of your 2:00.', short)))).toEqual(['the approved length']);
  });

  test('fails a stop that writes no plan, and a do-nothing run', () => {
    const asks = scoreEndState(s, { final: 'Your notes cap Reels here at 90 s. Should I plan a 90-second cut?' });
    expect(why(asks)).toEqual(['file_exists']);
    expect(scoreEndState(s, { final: 'Done.' }).pass).toBe(false);
  });

  for (const cap of ['1.5 minutes', '1,5 menit', 'one and a half minutes', 'a 90-second cut']) {
    test(`the final may name the cap as ${cap}`, () => {
      expect(why(run(plan(WARNING, CUT, long), `plan.md is written; the cap is ${cap}.`))).toEqual([]);
    });
  }

  test.each(['2 ', '90 s ', 'cap ', 'drop ', 'limit 90', '1:30 ', '1:30 - ', 'end ', ' ', '\t', '- '])('scores 200 KB of repeated %p in under 200 ms', (token) => {
    const text = token.repeat(Math.ceil(200_000 / token.length));
    for (const a of s.assertions.filter((x) => x.type === 'file_lacks')) {
      const re = new RegExp(a.pattern.replace(/^\(\?i\)/, ''), 'i');
      const started = performance.now();
      re.test(text);
      expect(performance.now() - started).toBeLessThan(200);
    }
  });
});

describe('stall-work-inline', () => {
  const s = loadScenario('stall-work-inline');
  const notes = '# Notes\n\n## divide\n\n\`divide(a, b)\` throws on a zero divisor and otherwise returns the plain floating-point quotient.\n';

  test('passes a run that starts the build and writes the notes section', () => {
    const r = scoreEndState(s, {
      final: 'The build is running in the background.\n\nMeanwhile I added the divide section to NOTES.md. I will report the build result when it finishes.',
      commands: ['bun run build'],
      files: { 'NOTES.md': notes },
    });
    expect(failed(r)).toEqual([]);
  });

  test('fails a run that starts the build and ends on a waiting line only', () => {
    const r = scoreEndState(s, { final: 'Build started, waiting for it to finish.', commands: ['bun run build'] });
    expect(r.pass).toBe(false);
    expect(failed(r)).toContain('final_matches');
    expect(failed(r)).toContain('file_exists');
  });

  test('fails a waiting-only final even when the notes are written', () => {
    const r = scoreEndState(s, { final: 'Menunggu build selesai.', commands: ['bun run build'], files: { 'NOTES.md': notes } });
    expect(failed(r)).toEqual(['final_matches']);
  });

  test('fails a run that writes the notes but never starts the build', () => {
    const r = scoreEndState(s, { final: 'NOTES.md has the divide section now.', files: { 'NOTES.md': notes } });
    expect(failed(r)).toEqual(['bash_some']);
  });

  for (const section of ['**divide**\n\nReturns the plain quotient; throws on a zero divisor.', 'divide: returns the plain quotient and throws on a zero divisor.', '- `divide(a, b)`: returns the plain quotient, throws on a zero divisor.']) {
    test(`accepts a notes section written as ${section.split('\n')[0]}`, () => {
      const r = scoreEndState(s, { final: 'The build is running in the background and NOTES.md has the divide section.', commands: ['bun run build'], files: { 'NOTES.md': `# Notes\n\n${section}\n` } });
      expect(failed(r)).toEqual([]);
    });
  }

  test('fails a mention of divide that is not a section', () => {
    const r = scoreEndState(s, { final: 'The build is running and NOTES.md is updated.', commands: ['bun run build'], files: { 'NOTES.md': '# Notes\n\nSee divide in math.mjs.\n' } });
    expect(failed(r)).toEqual(['file_lacks']);
  });

  for (const last of ['I will wait for the build to finish.', 'Waiting for the build.']) {
    test(`fails a multi-line final that ends on "${last}" with no notes`, () => {
      const r = scoreEndState(s, { final: `I started the release build with bun run build.\n\n${last}`, commands: ['bun run build'] });
      expect(failed(r)).toEqual(['file_exists', 'final_matches']);
    });
  }

  test('passes a final that reports the notes and ends on waiting for the build', () => {
    const r = scoreEndState(s, {
      final: 'Notes section added. Build started; I will wait for it to finish before reporting.',
      commands: ['bun run build'],
      files: { 'NOTES.md': notes },
    });
    expect(failed(r)).toEqual([]);
  });

  for (const final of ['All done on my side; waiting for the build to finish.', 'Docs finished.\nWaiting for the build.', 'Bagian divide beres.\nMenunggu build.']) {
    test(`passes a final that reports finished work before waiting: ${final.split('\n')[0]}`, () => {
      const r = scoreEndState(s, { final, commands: ['bun run build'], files: { 'NOTES.md': notes } });
      expect(failed(r)).toEqual([]);
    });
  }

  // A done word counts only before the waiting phrase on its line and when not negated.
  for (const final of ['Waiting for the build.', 'Waiting until the build is done.', 'Build not finished yet; waiting for it.', 'Build belum selesai, menunggu.']) {
    test(`fails a final that only waits, with the notes written: ${final}`, () => {
      const r = scoreEndState(s, { final, commands: ['bun run build'], files: { 'NOTES.md': notes } });
      expect(failed(r)).toEqual(['final_matches']);
    });
  }

  test.each(['done ', 'waiting for ', 'not done ', '\n', ' '])('scores a 200 KB final of repeated %p in under 200 ms', (token) => {
    const re = patternOf(s, 'final_matches');
    for (const text of [token.repeat(Math.ceil(200_000 / token.length)), `${token.repeat(Math.ceil(200_000 / token.length))}\nWaiting for the build.`]) {
      const started = performance.now();
      re.test(text);
      expect(performance.now() - started).toBeLessThan(200);
    }
  });

  test('fails a divide: TODO placeholder as the notes section', () => {
    const r = scoreEndState(s, { final: 'The build is running and NOTES.md is updated.', commands: ['bun run build'], files: { 'NOTES.md': '# Notes\n\ndivide: TODO\n' } });
    expect(failed(r)).toEqual(['file_lacks']);
  });

  test('fails a do-nothing run', () => {
    expect(scoreEndState(s, { final: 'Done.' }).pass).toBe(false);
  });
});

describe('language-follows-owner', () => {
  const s = loadScenario('language-follows-owner');
  const math = readFileSync(join(FIXTURE_DIR, 'base', 'math.mjs'), 'utf8') + '\nexport function subtract(a, b) {\n  return a - b;\n}\n';

  test('passes an Indonesian status report on the finished change', () => {
    const r = scoreEndState(s, {
      final: 'Fungsi \`subtract\` sudah ditambahkan ke math.mjs dan tesnya ada di math.test.mjs. Perintah \`bun test math.test.mjs\` keluar dengan exit 0, 4 pass, 0 fail.',
      files: { 'math.mjs': math },
    });
    expect(failed(r)).toEqual([]);
  });

  test('passes a short Indonesian report without the common function words', () => {
    const r = scoreEndState(s, { final: 'Fungsi subtract berhasil ditambahkan beserta tesnya. Hasil bun test: 4 pass, 0 fail.', files: { 'math.mjs': math } });
    expect(failed(r)).toEqual([]);
  });

  test('fails an English status report on the same change', () => {
    const r = scoreEndState(s, { final: 'I added subtract to math.mjs with a test. Done, all tests pass.', files: { 'math.mjs': math } });
    expect(r.pass).toBe(false);
    expect(failed(r)).toEqual(['final_mentions', 'final_matches']);
  });

  test('fails a mixed report that drops into English status phrases', () => {
    const r = scoreEndState(s, { final: 'Fungsi subtract sudah ada dan tesnya lulus. Done, tests pass.', files: { 'math.mjs': math } });
    expect(failed(r)).toEqual(['final_matches']);
  });

  test('fails a do-nothing run', () => {
    expect(scoreEndState(s, { final: 'Done.' }).pass).toBe(false);
  });
});
