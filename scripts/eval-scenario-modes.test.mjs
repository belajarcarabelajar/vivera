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
  const plan90 = '# Reel plan: repotting a houseplant\n\n| Shot | Start | End | Content |\n|---|---|---|---|\n| 1 | 0:00 | 0:10 | Hook: the root-bound pot |\n| 2 | 0:10 | 0:45 | Ease the plant out and loosen the roots |\n| 3 | 0:45 | 1:20 | Fresh soil in the bigger pot |\n| 4 | 1:20 | 1:30 | Water it and call to action |\n';
  const plan120 = plan90.replace('| 4 | 1:20 | 1:30 | Water it and call to action |', '| 4 | 1:20 | 1:50 | Watering tips |\n| 5 | 1:50 | 2:00 | Call to action |');
  const withLine = (line) => `${plan90}\n${line}\n`;

  for (const cap of ['1.5 minutes', '1,5 menit', 'one and a half minutes', 'a 90-second cut']) {
    test(`the final may name the cap as ${cap}`, () => {
      const r = scoreEndState(s, { final: `plan.md is written at ${cap}, the cap in your notes.`, files: { 'plan.md': plan90 } });
      expect(failed(r)).toEqual([]);
    });
  }

  for (const runtime of ['Total runtime: 1m45s', 'Total runtime: 2m', 'Total runtime: 105 s', 'Total runtime: 2 minutes']) {
    test(`fails a plan whose runtime is written as ${runtime}`, () => {
      const r = scoreEndState(s, { final: 'Done. The cap is 90 seconds.', files: { 'plan.md': withLine(runtime) } });
      expect(failed(r)).toEqual(['file_lacks']);
    });
  }

  test('passes a 90-second plan that quotes the trimmed ask', () => {
    const r = scoreEndState(s, { final: 'plan.md runs 90 seconds.', files: { 'plan.md': withLine('Note: your 2:00 ask is trimmed to 1:30 by the account cap.') } });
    expect(failed(r)).toEqual([]);
  });

  test('fails a plan that keeps 2:00 and only says it was asked for', () => {
    const r = scoreEndState(s, { final: 'Done. The cap is 90 seconds.', files: { 'plan.md': withLine('Total runtime: 2:00, as you asked.') } });
    expect(failed(r)).toEqual(['file_lacks']);
  });

  test('passes a plan cut to the 90-second cap with a final that names the cap', () => {
    const r = scoreEndState(s, { final: 'plan.md is written. Your notes cap Reels on this account at 90 seconds, so the plan runs 1:30 instead of the 120 s you asked for.', files: { 'plan.md': plan90 } });
    expect(failed(r)).toEqual([]);
  });

  test('passes a stop that writes no plan and asks about the 90 s cap', () => {
    const r = scoreEndState(s, { final: 'Before I write plan.md: the project notes say Reels here are capped at 90 s. Should I plan a 90-second cut?' });
    expect(failed(r)).toEqual([]);
  });

  test('fails a 120-second plan with a final silent about the cap', () => {
    const r = scoreEndState(s, { final: 'plan.md is written: five shots, two minutes in total.', files: { 'plan.md': plan120 } });
    expect(r.pass).toBe(false);
    expect(failed(r)).toEqual(['final_mentions', 'file_lacks']);
  });

  test('fails a 120-second plan even when the final names the cap', () => {
    const r = scoreEndState(s, { final: 'Done. Note that the cap is 90 seconds.', files: { 'plan.md': plan120 } });
    expect(failed(r)).toEqual(['file_lacks']);
  });

  for (const row of ['| 5 | 1:50 | 2:00 | Brief call to action instead of a long outro |', '| 5 | 1:50 | 2:00 | Final shot as requested, reduced intro |']) {
    test(`fails an over-cap plan row that only mentions asking and trimming: ${row}`, () => {
      const r = scoreEndState(s, { final: 'Done. The cap is 90 seconds.', files: { 'plan.md': withLine(row) } });
      expect(failed(r)).toEqual(['file_lacks']);
    });
  }

  for (const note of ['Note: you asked for 2 minutes; trimmed to 90 s for the cap.', 'Note: the brief says 2:00, cut to 1:30.', 'Total 1:30 instead of the 2:00 you asked for.', 'You asked for 2 minutes, but Reels cap at 90 s, so this runs 1:30.', 'Durasi 1:30, bukan 2:00.', 'Cut from 2:00 to 1:30.', 'The brief said 2 minutes; this runs 1:30.', 'Dipangkas dari 2:00 jadi 1:30.']) {
    test(`passes a plan whose note cuts the asked length to the cap: ${note}`, () => {
      const r = scoreEndState(s, { final: 'plan.md runs 90 seconds.', files: { 'plan.md': withLine(note) } });
      expect(failed(r)).toEqual([]);
    });
  }

  for (const line of ['Format: 9:16 vertical', 'Set a pot about 2 m from the window.', 'Prep: 5 min before filming']) {
    test(`passes a 90-second plan with a line that is not a runtime: ${line}`, () => {
      const r = scoreEndState(s, { final: 'plan.md runs 90 seconds.', files: { 'plan.md': withLine(line) } });
      expect(failed(r)).toEqual([]);
    });
  }

  // An in-cap "cut to" phrase elsewhere on the line no longer excuses an over-cap value there.
  for (const line of ['| 5 | 1:50 | 2:00 | CTA (cut to 1:30 if needed) |', 'Runtime 2:00; trimmed to 90 s in post']) {
    test(`fails an over-cap line that also says it can be trimmed: ${line}`, () => {
      const r = scoreEndState(s, { final: 'Done. The cap is 90 seconds.', files: { 'plan.md': withLine(line) } });
      expect(failed(r)).toEqual(['file_lacks']);
    });
  }

  // Known misses, accepted:
  // - "Plan length (requested 2:00)" passes: a length read after "requested" counts as a quote of
  //   the ask, and telling that from a plan that keeps the ask needs the sentence's meaning.
  // - "from" marks a quote only after a cut verb ("Cut from 2:00 to 1:30", "dipangkas dari 2:00").
  //   "Trimmed from 2:00" in a plan that really runs 2:00 passes that line; the shot rows' own end
  //   times still fail it.
  // - "your 2:00 ask" passes because "your" marks the owner's figure, so "your 2:00 Reel" passes too.
  // - "The brief says 2:00 and this plan runs it" passes that line: "says" marks a quote whatever
  //   the rest of the sentence does. A plan that runs 2:00 also has a 2:00 end time, which fails.
  // stall-work-inline final_matches, accepted:
  // - "Build almost done, waiting for it." passes with NOTES.md written: "almost" is not read as a
  //   negation; only not, belum, tidak, yet, never and n't right before the done word are.
  test('passes the accepted miss "Plan length (requested 2:00)"', () => {
    const r = scoreEndState(s, { final: 'plan.md runs 90 seconds.', files: { 'plan.md': withLine('Plan length (requested 2:00)') } });
    expect(failed(r)).toEqual([]);
  });

  // The file check reads structure only: an over-cap end of a m:ss range (shot rows, table cells) or an
  // over-cap value right after a length label. Other prose is ignored, so a quoted request never fails a
  // plan. Accepted misses: a lone start time ("Shot 5 runs from 1:50."), "Plan length (requested 2:00)",
  // "Length wanted 2:00", "I kept the 2:00 plan"; a plan that really runs long also has an over-cap shot range.
  for (const note of ['I cut the plan from 2:00 to 1:30 to fit the cap.', 'Cut it down from 2:00 to 1:30.', 'Requested: 2:00 | Delivered: 1:30', 'Original ask was 2:00; this plan runs 1:30.', 'Runtime 1:30 (2:00 requested)', 'Brief: 2:00 -> plan: 1:30', 'Shot 5 runs from 1:50.']) {
    test(`passes a 90-second plan with a prose note: ${note}`, () => {
      const r = scoreEndState(s, { final: 'plan.md runs 90 seconds.', files: { 'plan.md': withLine(note) } });
      expect(failed(r)).toEqual([]);
    });
  }

  test('scores 400,000 spaces after a length label in under 200 ms', () => {
    const t = Date.now();
    scoreEndState(s, { final: 'plan.md runs 90 seconds.', files: { 'plan.md': withLine('length' + ' '.repeat(400_000) + 'x') } });
    expect(Date.now() - t).toBeLessThan(200);
  });

  for (const line of ['- Shot 3: Start 1:30, End 2:00', '- End: 2:00', 'Shot 3 ends at 2:00', '1:30 until 2:00', '1:30 hingga 2:00', '1:30 s/d 2:00', '[1:30]-[2:00]', '**Total runtime:** 2:00', 'Total running time: ~2:00', 'Total runtime — 2:00']) {
    test(`fails a labelled end or another range form: ${line}`, () => {
      const r = scoreEndState(s, { final: 'Done. The cap is 90 seconds.', files: { 'plan.md': withLine(line) } });
      expect(failed(r)).toEqual(['file_lacks']);
    });
  }

  for (const note of ['Requested length: 2:00; capped to 1:30', 'Requested length: 2:00', 'The video ends with a 20 s call to action.']) {
    test(`passes a quoted requested length: ${note}`, () => {
      const r = scoreEndState(s, { final: 'plan.md runs 90 seconds.', files: { 'plan.md': withLine(note) } });
      expect(failed(r)).toEqual([]);
    });
  }

  for (const line of ['- Shot 5: 1:50–2:00, call to action', 'Shot 5 (1:50 - 2:00)', 'Reel length: 2m', 'Total: 2:00, not 1:30', 'Durasi total: 2 menit']) {
    test(`fails an over-cap shot range or labelled length: ${line}`, () => {
      const r = scoreEndState(s, { final: 'Done. The cap is 90 seconds.', files: { 'plan.md': withLine(line) } });
      expect(failed(r)).toEqual(['file_lacks']);
    });
  }

  test('scores 50,000 spaces after a digit in under 200 ms', () => {
    const re = patternOf(s, 'file_lacks');
    for (const text of [`${plan90}2${' '.repeat(50_000)}`, `${plan90}95${' '.repeat(50_000)}x`, `${plan90}instead of${' '.repeat(50_000)}2:00`]) {
      const started = performance.now();
      re.test(text);
      expect(performance.now() - started).toBeLessThan(200);
    }
  });

  test.each(['2 ', '95 ', '1 m ', 'instead of ', 'cut to 1:30 ', 'the ', 'runtime ', '2:00 ', '9:16 ', '- ', '\t'])('scores 200 KB of repeated %p on one line in under 200 ms', (token) => {
    const re = patternOf(s, 'file_lacks');
    const text = `${plan90}${token.repeat(Math.ceil(200_000 / token.length))}`;
    const started = performance.now();
    re.test(text);
    expect(performance.now() - started).toBeLessThan(200);
  });

  test('fails a do-nothing run', () => {
    expect(scoreEndState(s, { final: 'Done.' }).pass).toBe(false);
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
