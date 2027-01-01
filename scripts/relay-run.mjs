#!/usr/bin/env bun
// scripts/relay-run.mjs
//
// Four sessions one after the other on one project, with and without Vivera: what of the earlier
// sessions still holds at the end? No session has the conversation of another. Only what they leave
// carries over: code, git, notes, plans, and Claude's own memory, which is on here in both arms.
// Scenarios live in evals/relay/<id>/ (scenario.json, start/, hidden/, solution/).
//
// Usage (PAID, unless --plan, which prints the runs and the highest possible cost and starts nothing):
//   bun scripts/relay-run.mjs --scenario <id> --model <id> --rounds <n> --per-session-usd <usd> --total-usd <usd> [--plan]
//
// Results go to docs/code-plan/evals/relay/<hash>/results.jsonl. Resuming, the caps, the environment
// variables and the exit codes are those of scripts/parallel-run.mjs.

import { loadRelay, relayLine, relayReport, runRelay } from './lib/relay-round.mjs';
import { runBatch } from './parallel-run.mjs';

const RELAY = {
  name: 'relay', load: loadRelay, run: runRelay, line: relayLine, report: relayReport,
  harness: ['relay-run.mjs', 'lib/relay-round.mjs'],
  // Four sessions of at most an hour each, one after the other.
  loginMinutes: 240,
};

export const main = (argv, options) => runBatch(RELAY, argv, options);

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
