// scripts/lib/plan-publish-daily.mjs
//
// The checks the daily drift job (scripts/plan-mirror-check.sh) adds to
// plan-publish.mjs: which plans count as finished (--complete-only, for the
// publish and for which drift fails the check), and which
// plans a checkout behind its upstream is missing (--check --all --fetch).
// Split out of plan-publish.mjs to keep it under its size ceiling.

import { readFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { splitFrontmatter } from '../plan-publish-frontmatter.mjs';
import { enumeratePlans } from '../plan-publish-registry.mjs';

// ---------- plan status (--complete-only) ----------
//
// The daily drift job publishes only finished plans (2026-12-14, Iwan: "only
// completed plans are published"). A plan is finished when its frontmatter
// says `status: Complete`; the trailing "# Draft|Approved|..." comment that
// plan templates carry is not part of the value. A sibling file without a
// status of its own (`<plan>.evidence.md`, `<plan>.usulan.md`) follows the
// plan it belongs to: the part of its name before the first dot, plus .md, in
// the same folder. No status and no parent means not finished.
function ownStatus(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const { frontmatter } = splitFrontmatter(text);
  const m = /^status[ \t]*:[ \t]*(.*?)[ \t]*$/m.exec(frontmatter || '');
  if (!m) return null;
  const value = m[1].replace(/\s+#.*$/, '').replace(/^["'](.*)["']$/, '$1').trim();
  return value || null;
}

export function planStatus(planPath) {
  const own = ownStatus(planPath);
  if (own) return own;
  const base = path.basename(planPath);
  const stem = base.slice(0, base.indexOf('.'));
  const parent = path.join(path.dirname(planPath), `${stem}.md`);
  if (parent === planPath || !existsSync(parent)) return null;
  return ownStatus(parent);
}

export const isComplete = (planPath) => planStatus(planPath) === 'Complete';

// ---------- behind the upstream (--check --all) ----------
//
// The mirror is compared with the LOCAL checkout, so a checkout that is behind
// its upstream used to report clean while the remote held newer plan text
// (pubmy, 2026-12-14: 2 commits behind, 1 plan different). For every mirrored
// project that is a git checkout with an upstream, the plans that changed on
// the upstream since the merge base are reported as BEHIND. The refs are the
// last fetched ones; --fetch runs `git fetch` per project first (60 s each; a
// failed fetch is a warning and the last known refs are used).
function gitIn(cwd, args, timeout = 60000) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout });
  return { ok: r.status === 0, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}

export function behindPlans(registry, { fetch }) {
  const out = new Map();
  for (const p of registry.projects) {
    if (p.mirror === false || !existsSync(p.root)) continue;
    if (!gitIn(p.root, ['rev-parse', '--is-inside-work-tree']).ok) continue;
    if (fetch) {
      const f = gitIn(p.root, ['fetch', '--quiet']);
      if (!f.ok) console.error(`⚠️  ${p.name}: git fetch failed, using the last fetched refs (${f.err || 'no output'})`);
    }
    const up = gitIn(p.root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
    if (!up.ok || !up.out) continue;
    const count = Number(gitIn(p.root, ['rev-list', '--count', 'HEAD..@{u}']).out || 0);
    if (!count) continue;
    const changed = gitIn(p.root, ['diff', '--name-only', '--relative', 'HEAD...@{u}', '--', path.join('docs', 'code-plan', 'plans')]);
    for (const rel of changed.out.split('\n').filter((x) => x.endsWith('.md'))) {
      out.set(path.join(p.root, rel), `local checkout is ${count} commit(s) behind ${up.out}; the upstream has a newer version of this plan (git pull, then publish)`);
    }
  }
  return out;
}

// --check: one row per plan, BEHIND rows first resolved from behindPlans().
// checkOne is passed in so the freshness verdict stays in plan-publish.mjs.
//
// completeOnly (2026-12-23, Iwan): the daily job never publishes an unfinished
// plan, so its DRIFT or MISSING mirror is expected and failed the job every day
// a plan was in progress. It is printed as a note instead. A file with no status
// and no parent plan still fails, because nothing says it is in progress, and so
// does every other state (BEHIND, REFUSED, ERROR).
const NOTE_STATES = new Set(['DRIFT', 'MISSING']);

function isInProgress(planPath) {
  const status = planStatus(planPath);
  return status !== null && status !== 'Complete';
}

export function runCheck(registry, planPaths, { all, fetch = false, completeOnly = false }, checkOne) {
  let plans;
  try {
    plans = all ? enumeratePlans(registry) : planPaths;
  } catch (e) {
    console.error(`❌ ${e.message}`);
    process.exit(1);
  }

  if (plans.length === 0) {
    console.log(all
      ? '✅ No plans found under any mirror:true project. Nothing to check.'
      : '✅ Nothing to check: no plan given and --all was not passed.');
    process.exit(0);
  }

  const behind = all ? behindPlans(registry, { fetch }) : new Map();
  // A plan that exists only on the upstream has no local file to enumerate.
  const upstreamOnly = [...behind.keys()].filter((p) => !plans.includes(p));
  const total = plans.length + upstreamOnly.length;

  let failed = 0;
  let noted = 0;
  for (const p of [...plans, ...upstreamOnly]) {
    let row;
    try {
      row = behind.has(p)
        ? { label: path.basename(p), dest: p, state: 'BEHIND', detail: behind.get(p) }
        : checkOne(registry, p);
    } catch (e) {
      row = { label: path.basename(p), dest: p, state: 'ERROR', detail: e.message };
    }
    if (row.state === 'OK') {
      console.log(`✅ ${row.label} -> ${row.detail}`);
    } else if (completeOnly && NOTE_STATES.has(row.state) && isInProgress(p)) {
      noted++;
      console.log(`📝 ${row.label}: ${row.state} — ${row.detail} (unfinished plan, not a failure)`);
    } else {
      failed++;
      console.error(`❌ ${row.label}: ${row.state} — ${row.detail}`);
    }
  }

  if (failed === 0) {
    console.log(noted === 0
      ? `✅ All ${total} mirror(s) match their source.`
      : `✅ ${total - noted}/${total} mirror(s) match their source, ${noted} of unfinished plans differ (📝 above).`);
    process.exit(0);
  }
  console.error(`   ${failed}/${total} mirror(s) drifted, missing or behind.`);
  console.error('   Fix: bun scripts/plan-publish.mjs <plan>');
  console.error('        (--all for every plan). Publish when the plan is FINISHED, not when it is');
  console.error('        approved: stage 1 right after Validation: OK so a human can review it in the');
  console.error('        vault, stage 2 after approval, stage 3 after execution and the debt sweep.');
  process.exit(1);
}
