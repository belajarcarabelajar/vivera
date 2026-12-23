#!/usr/bin/env bun
// scripts/gate-cloud.mjs
//
// The targeted gate in a cloud container through ma-run, always with the flags the gate needs
// there (a base for the diff, and the tools a bare container lacks), then a receipt for HEAD.
// GATE_CLOUD_MA_RUN replaces the ma-run binary (the tests use a stub).
//
// Exit: the exit code of ma-run, or 1 when a commit check that runs here fails; 2 also for usage, a git error, or ma-run missing.

import { spawnSync } from 'node:child_process';
import { parseArgs, runSuites } from './ci-targeted.mjs';
import { copySuite, secretSuite } from './lib/ci-targeted-always.mjs';
import { gitText } from './lib/git.mjs';
import { writeReceipt } from './lib/gate-receipt.mjs';

const USAGE = 'usage: gate-cloud.mjs [--base <ref>] [--waive-eval <reason>]';
const TOOLS = 'tgrep,gh,chromium';

function main(argv) {
  let opts;
  let repo;
  let sha;
  try {
    opts = parseArgs(argv);
    if (opts.root || opts.plan || opts.full) throw new Error('--root, --plan and --full go with bun run ci:targeted');
    if (opts.help) {
      console.log(USAGE);
      return 0;
    }
    repo = gitText(process.cwd(), ['rev-parse', '--show-toplevel']).trim();
    // Read before the run: a commit made meanwhile is not the one the container tested.
    sha = gitText(repo, ['rev-parse', 'HEAD']).trim();
  } catch (e) {
    console.error(`${e.message}\n${USAGE}`);
    return 2;
  }
  const { base, waiveEval } = opts;
  const gate = ['bun', 'run', 'ci:targeted', '--base', base, ...(waiveEval ? ['--waive-eval', waiveEval] : [])];
  const r = spawnSync(process.env.GATE_CLOUD_MA_RUN || 'ma-run', ['--base', base, '--tools', TOOLS, '--', ...gate], { cwd: repo, stdio: 'inherit' });
  if (r.error) {
    console.error(`cannot start ma-run (${r.error.message}); run the gate locally: bun run ci:targeted`);
    return 2;
  }
  // Only 0 and 1 are the gate's own verdict; every other code means it did not finish.
  if (r.status !== 0 && r.status !== 1) {
    console.error(`ma-run exited ${r.status ?? r.signal}: the gate has no verdict, so no receipt was written`);
    return r.status ?? 1;
  }
  // ma-run ships the branch as one commit with its own message, so the two suites that read every
  // commit run again here, on the real history.
  const code = r.status || runSuites([copySuite(base), secretSuite(base)], { root: repo }).code;
  try {
    // Never dirty: the container tests the pushed commit, not this tree.
    writeReceipt(repo, { sha, base, code, dirty: false, waived: waiveEval ? [{ suite: 'eval', reason: waiveEval }] : [], source: 'cloud' });
  } catch (e) {
    console.error(`warning: gate receipt not written: ${e.message}`);
  }
  return code;
}

process.exitCode = main(process.argv.slice(2));
