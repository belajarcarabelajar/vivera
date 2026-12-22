// scripts/plan-mirror-check.test.mjs
//
// Behaviour of scripts/plan-mirror-check.sh with a fake `bun` first on PATH,
// so no test touches the vault or a real plan. The fake records each call and
// answers with the exit code and output the test asks for.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'plan-mirror-check.sh');

const FAKE_BUN = [
  '#!/usr/bin/env bash',
  'printf "%s\\n" "$*" >>"$FAKE_CALLS"',
  'case " $* " in',
  '  *" --check "*) printf "%s\\n" "$FAKE_CHECK_OUT" >&2; exit "$FAKE_CHECK_RC" ;;',
  '  *) printf "%s\\n" "$FAKE_PUB_OUT" >&2; exit "$FAKE_PUB_RC" ;;',
  'esac',
  '',
].join('\n');

function run({ pubRc = 0, checkRc = 0, env = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-mirror-check-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'bun'), FAKE_BUN, { mode: 0o755 });
  const calls = path.join(dir, 'calls.txt');
  const r = spawnSync('bash', [SCRIPT], {
    encoding: 'utf8',
    env: {
      PATH: `${bin}:/usr/bin:/bin`,
      HOME: dir,
      FAKE_CALLS: calls,
      FAKE_PUB_RC: String(pubRc),
      FAKE_PUB_OUT: [
        '⏭️  SKIPPED-IDEMPOTENT /p/old-plan.md -> /v/old-plan.md (source_hash 2cb9668a2e76 unchanged)',
        '✅ published /p/new-plan.md -> 01 - Projects/x/plans/new-plan.md (10 bytes, source_hash 836bb89d1ac3) [staged in vault]',
        '   tally: 10 total · 2 published · 8 skipped-idempotent · 0 failed',
      ].join('\n'),
      FAKE_CHECK_RC: String(checkRc),
      FAKE_CHECK_OUT: checkRc === 0 ? '✅ All 10 mirror(s) match their source.' : '❌ a.md: DRIFT\n   1/10 mirror(s) drifted, missing or behind.',
      ...env,
    },
  });
  const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');
  const out = {
    status: r.status,
    calls: read(calls).trim().split('\n').filter(Boolean),
    stdout: r.stdout,
    log: read(path.join(dir, '.local', 'state', 'plan-mirror', 'mirror-check.log')),
  };
  fs.rmSync(dir, { recursive: true, force: true });
  return out;
}

test('publishes stale Complete mirrors, then checks with --fetch', () => {
  const r = run();
  assert.deepEqual(r.calls, ['scripts/plan-publish.mjs --all --complete-only', 'scripts/plan-publish.mjs --check --all --complete-only --fetch']);
  assert.equal(r.status, 0);
});

test('the log records the publish tally and the check verdict', () => {
  const r = run();
  assert.match(r.log, /publish exit=0 .*2 published/);
  assert.match(r.log, /exit=0 clean .*All 10 mirror\(s\) match/);
});

test('the journal gets the published lines and the tally, not one line per skipped plan', () => {
  const r = run();
  assert.doesNotMatch(r.stdout, /old-plan\.md/);
  assert.match(r.stdout, /published \/p\/new-plan\.md/);
  assert.match(r.stdout, /tally: 10 total/);
});

test('drift left after the publish still fails the run', () => {
  const r = run({ checkRc: 1 });
  assert.equal(r.status, 1);
  assert.match(r.log, /DRIFT/);
});

test('a failed publish fails the run even when the check passes', () => {
  const r = run({ pubRc: 1 });
  assert.equal(r.calls.length, 2, 'the check still runs after a failed publish');
  assert.equal(r.status, 1);
  assert.match(r.log, /publish exit=1/);
});

test('PLAN_MIRROR_CHECK_ONLY=1 restores the check-only run', () => {
  const r = run({ env: { PLAN_MIRROR_CHECK_ONLY: '1' } });
  assert.deepEqual(r.calls, ['scripts/plan-publish.mjs --check --all --complete-only --fetch']);
  assert.equal(r.status, 0);
});
