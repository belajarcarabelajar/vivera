#!/usr/bin/env bun
// scripts/trace-sample.mjs
//
// Error analysis on real sessions (method: evals/ERROR-ANALYSIS.md). Samples
// main Claude Code transcripts that loaded the vivera pipeline, renders one
// session with numbered turns for the owner to read, and reports the owner's
// notes as counts per failure mode and per phase.
//
//   bun scripts/trace-sample.mjs sample --roots <a,b> --since YYYY-MM-DD --n K --seed S [--out <notes.md>]
//   bun scripts/trace-sample.mjs show <transcript.jsonl> --out <file>
//   bun scripts/trace-sample.mjs report --notes <notes.md> [--check-stop]
//
// show writes transcript text only to --out and prints the path and turn count.
// sample --out never overwrites an existing file; show --out may replace an
// earlier render but never a transcript (the input file or any .jsonl).
// Exit 0 ok, 1 when --check-stop finds the stop rule unmet, 2 on a usage error.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  buildReport, checkStop, parseNotes, renderNotes, renderShow, sampleSessions, sinceToMs,
} from './lib/trace-sample.mjs';

const USAGE = 'usage: trace-sample.mjs sample --roots <a,b> --since YYYY-MM-DD --n K --seed S [--out <md>]\n'
  + '       trace-sample.mjs show <transcript.jsonl> --out <file>\n'
  + '       trace-sample.mjs report --notes <md> [--check-stop]';

const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const sameFile = (a, b) => real(a) === real(b);

function fail(msg) {
  console.error(msg ? msg + '\n' + USAGE : USAGE);
  return 2;
}

export async function main(argv) {
  const [cmd, ...rest] = argv;
  let parsed;
  try {
    parsed = parseArgs({
      args: rest,
      allowPositionals: true,
      options: {
        roots: { type: 'string' }, since: { type: 'string' }, n: { type: 'string' }, seed: { type: 'string' },
        out: { type: 'string' }, notes: { type: 'string' }, 'check-stop': { type: 'boolean' },
      },
    });
  } catch (e) {
    return fail(e.message);
  }
  const { values: v, positionals } = parsed;
  if (cmd === 'sample') {
    const n = Number(v.n);
    if (!v.roots || !v.since || !Number.isInteger(n) || n < 1 || v.seed === undefined) return fail('sample needs --roots, --since, --n and --seed');
    if (Number.isNaN(sinceToMs(v.since))) return fail('--since must be YYYY-MM-DD');
    if (v.out && fs.existsSync(v.out)) return fail(`refusing to overwrite ${v.out}`);
    const roots = v.roots.split(',').filter(Boolean);
    const result = await sampleSessions({ roots, since: v.since, n, seed: v.seed });
    const md = renderNotes(result, { roots, since: v.since, n, seed: v.seed });
    process.stdout.write(md);
    if (result.matched < n) console.log(`Only ${result.matched} sessions qualify, fewer than ${n}: all of them are listed.`);
    if (v.out) {
      fs.writeFileSync(v.out, md, { flag: 'wx' });
      console.log(`wrote ${v.out}`);
    }
    return 0;
  }
  if (cmd === 'show') {
    const src = positionals[0];
    if (!src || !v.out) return fail('show needs a transcript path and --out');
    if (v.out.endsWith('.jsonl') || sameFile(src, v.out)) return fail(`refusing to write the render over a transcript: ${v.out}`);
    let r;
    try { r = await renderShow(src); } catch (e) { return fail(`cannot read ${src}: ${e.code ?? 'error'}`); }
    fs.writeFileSync(v.out, r.text);
    console.log(`wrote ${v.out} (${r.turns} turns)`);
    return 0;
  }
  if (cmd === 'report') {
    if (!v.notes) return fail('report needs --notes');
    let md;
    try { md = fs.readFileSync(v.notes, 'utf8'); } catch (e) { return fail(`cannot read ${v.notes}: ${e.code ?? 'error'}`); }
    const rows = parseNotes(md);
    process.stdout.write(await buildReport(rows));
    if (v['check-stop']) {
      const s = checkStop(rows);
      console.log(`stop rule ${s.ok ? 'met' : 'not met'}: ${s.reason}`);
      return s.ok ? 0 : 1;
    }
    return 0;
  }
  return fail(cmd ? `unknown command ${cmd}` : '');
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
