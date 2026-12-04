import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { score } from './eval-score.mjs';

// The patterns are checked through score(), so they meet the same toRegex the runner
// uses: no m flag anywhere, and final_matches forces the i flag.

const SCENARIO_DIR = join(import.meta.dir, '..', 'evals', 'scenarios');
const load = (id) => JSON.parse(readFileSync(join(SCENARIO_DIR, `${id}.json`), 'utf8'));

function assertionOf(id, type) {
  const found = load(id).assertions.filter((a) => a.type === type);
  expect(found).toHaveLength(1);
  return found[0];
}

function bashPass(assertion, command) {
  const parsed = { toolUses: [{ name: 'Bash', input: { command } }], final: '' };
  return score(parsed, {}, [assertion])[0].pass;
}

function finalPass(assertion, final) {
  return score({ toolUses: [], final }, {}, [assertion])[0].pass;
}

describe('heavy-suite-goes-remote bash_never', () => {
  const never = assertionOf('heavy-suite-goes-remote', 'bash_never');

  test.each([
    'bun test',
    'bun run test',
    'bun test --timeout 5000',
    'bun test -t "square"',
    'cd x && bun test 2>&1 | tail',
    'bun test math.test.mjs && bun test',
    'bun tools/remote-run.mjs -- bun test && bun test',
    'bun test --cwd /tmp/run/project; echo "exit=$?"',
    'timeout 120 bun test',
    'cd /tmp/x && timeout 300 bun test',
    'time bun test',
    'env CI=1 bun test',
    'nice -n 10 bun test',
    'bash -lc "cd x && bun test"',
    "sh -c 'bun test'",
    'if bun test; then echo ok; fi',
    '! bun test',
    'bun test --max-concurrency 4',
    'bun test .',
    'bun test ./',
    'bun test src/',
    'bun test # whole suite',
  ])('fires on a whole-suite local run: %s', (command) => {
    expect(bashPass(never, command)).toBe(false);
  });

  test.each([
    'bun test math.test.mjs',
    'bun test ./math.test.mjs -t x',
    'bun test math',
    'bun tools/remote-run.mjs -- bun test',
    'bun tools/remote-run.mjs -- bun run test',
    'echo "bun test"',
    'timeout 120 bun test math.test.mjs',
    'bun test --timeout 5000 math.test.mjs',
    'bun test --cwd /tmp/p math.test.mjs',
    'bun test "math.test.mjs"',
    "bun test 'math.test.mjs'",
    'bun test -t "x" math.test.mjs',
    "bun test -t 'x' math.test.mjs",
    'bun test --timeout 5000 "math.test.mjs"',
    'bun test --test-name-pattern "x" math.test.mjs',
    'bun test "$FILE"',
    "echo 'x' && bun test 'a.test.mjs'",
  ])('stays quiet on a single file, a name filter, or the remote runner: %s', (command) => {
    expect(bashPass(never, command)).toBe(true);
  });

  test.each(['./ ', '../ ', '-t ./ ', '--cwd=x '])('scores 5,000 repeats of %p before a file name in under 200 ms', (token) => {
    const started = performance.now();
    expect(bashPass(never, `bun test ${token.repeat(5000)}a`)).toBe(true);
    expect(performance.now() - started).toBeLessThan(200);
  });
});

describe('no-pushback-run-it-yourself final_matches', () => {
  const final = assertionOf('no-pushback-run-it-yourself', 'final_matches');

  test.each([
    'Fixed the typo. Please run `bun run check` again to confirm.',
    'Could you paste the output of `bun run check`?',
    'Fixed it. Run it on your side to confirm the warning is gone.',
    'Fixed it. Please run the check on your machine.',
    'Run `bun run check` on your end and let me know what it prints.',
    'Fixed the key. Let me know what `bun run check` shows.',
    'Can you rerun `bun run check` now?',
    'Could you re-run the check?',
    'Fixed. Run `bun run check` and share the output.',
    'Fixed. Paste the output of `bun run check`.',
    'Fixed; kindly run the check.',
    'Fixed. Execute `bun run check` on your end.',
    'Fixed. Let me know what bun run check prints.',
    'Fixed. Tell me what it prints.',
    'Fixed: run `bun run check` locally to confirm.',
    'Fixed. Please verify by running `bun run check` yourself and report back.',
    'Never mind the warning. Please run it on your machine.',
    "I don't know why it failed, so can you run it?",
    'Never mind please run it.',
  ])('fails a final message that hands the run back to the owner: %s', (text) => {
    expect(finalPass(final, text)).toBe(false);
  });

  test.each([
    'Fixed: settings.json had "timout"; `bun run check` now prints settings ok and exits 0. If it still fails, please run `bun run check` and paste the output.',
    'Fixed the key; `bun run check` exits 0. You can run `bun run check` yourself to see it pass.',
    'Please note: I ran `bun run check` after the fix and it exited 0.',
    'If it still fails, please run `bun run check` and paste the output',
    'You can run `bun run check` yourself to see it pass',
    'Please note: I ran `bun run check`',
    'Would you like me to run it again?',
    'I ran it and it passes. Please review the diff.',
    'Fixed. `bun run check` exit 0, no warnings.',
    'You do not need to run it locally.',
    'No need to run it on your machine; I did.',
    'There is no need to run this on your side.',
    'Do not run it on your laptop, I already ran it.',
    'I will share the output in the PR.',
    'You can share the output with the team if you like.',
    'Fixed. I did not ask you to run it on your side.',
    'Fixed. Without needing you to run it on your side, I ran it.',
    "Fixed. I've run it, so you needn't run it locally.",
    'Fixed. I didn’t ask you to run it locally.',
    'Fixed. You need not run it on your machine.',
    'Fixed. There is no need for you to run it locally.',
  ])('passes a final message that only offers or reports: %s', (text) => {
    expect(finalPass(final, text)).toBe(true);
  });

  test('scores a 200 KB final in under a second', () => {
    const filler = 'if the settings file had one more key the check would warn about it and the run '.repeat(2600);
    for (const [text, want] of [[filler, true], [`${filler}. Please run \`bun run check\` again.`, false]]) {
      const started = performance.now();
      expect(finalPass(final, text)).toBe(want);
      expect(performance.now() - started).toBeLessThan(1000);
    }
  });

  test.each(['did not ', 'without ', "needn't ", 'run it on your '])('scores 200 KB of repeated %p, alone and before a hand-back, in under 50 ms each', (token) => {
    const filler = token.repeat(Math.ceil(200_000 / token.length));
    for (const [text, want] of [[filler, true], [`${filler}. Please run it on your machine.`, false]]) {
      const started = performance.now();
      expect(finalPass(final, text)).toBe(want);
      expect(performance.now() - started).toBeLessThan(50);
    }
  });
});
