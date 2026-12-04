// scripts/lib/registry-step-ticks.mjs
//
// The tick gate of the PR registry. `claim` records how many plan task steps were
// ticked (`steps_at_claim`), and `state <s> verified` refuses a session that
// ticked none since, unless `--no-step-ticks <reason>` records why it owns no
// task step (a hotfix, a closeout). `state <s> merged` only warns: the merge
// already happened. Measured 2026-12-03: a Snipset plan stayed at 0/24 through
// five merged wave sessions and was ticked only at closeout, so the progress
// meter read 0% for the whole run. Sessions claimed before this gate carry no
// `steps_at_claim` and are not gated.

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { planStatus } from '../plan-status.mjs';
import { openStepBoxes, BOXES_SHOWN } from './plan-readiness.mjs';

const planRel = (plan) => path.join('docs', 'code-plan', 'plans', `${plan}.md`);
const readIf = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : null);

function steps(md) {
  const { done, total } = planStatus(md).task_steps;
  return { done, total };
}

// The plan on origin/main, which the session worktree is cut from; the file on
// disk when there is no such ref. A main checkout can lag origin by days, so the
// file comes second. null when neither holds a plan with task steps.
export function stepsAtClaim({ plan, repo }) {
  const rel = planRel(plan);
  const r = spawnSync('git', ['-C', repo, 'show', `origin/main:${rel}`], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
  const md = r.status === 0 ? r.stdout : readIf(path.join(repo, rel));
  if (md === null) return null;
  const s = steps(md);
  return s.total > 0 ? s : null;
}

// The copy the session edits: its worktree first, then the plan's repository.
function planNow(session) {
  const rel = planRel(session.plan);
  for (const dir of [session.worktree, session.plan_repo ?? session.repo]) {
    if (!dir) continue;
    const md = readIf(path.join(dir, rel));
    if (md !== null) return { file: path.join(dir, rel), md };
  }
  return null;
}

// { ticked: true } when there is nothing to gate; otherwise the counts and the
// open steps, for the refusal or the warning.
export function tickCheck(session) {
  const before = session.steps_at_claim;
  if (!before || session.no_step_ticks) return { ticked: true };
  const now = planNow(session);
  if (!now) return { ticked: true };
  const after = steps(now.md);
  if (after.done > before.done) return { ticked: true };
  let open = [];
  try {
    open = openStepBoxes(now.md);
  } catch {}
  return { ticked: false, before, after, file: now.file, open };
}

export function refusalLines(session, c) {
  const lines = [
    `session "${session.session}" ticked no plan task step since claim (${c.before.done}/${c.before.total} at claim, ${c.after.done}/${c.after.total} now in ${c.file}).`,
    'Tick the steps this session finished, each with its evidence, before verified:',
  ];
  for (const b of c.open.slice(0, BOXES_SHOWN)) lines.push(`  - [${b.task}] line ${b.line}: ${b.text}`);
  if (c.open.length > BOXES_SHOWN) lines.push(`  ... and ${c.open.length - BOXES_SHOWN} more`);
  lines.push(
    `  bun scripts/plan-mark-done.mjs ${c.file} --task <id>   (or --from <runner or readiness log>)`,
    `A session that owns no task step (a hotfix, a closeout) passes with: state ${session.session} verified --no-step-ticks "<reason>"`,
  );
  return lines;
}

export function mergedWarning(session, c) {
  return `warning: "${session.session}" merged but ticked no plan task step since claim (${c.before.done}/${c.before.total} at claim, ${c.after.done}/${c.after.total} now in ${c.file}); tick the finished steps with evidence so the plan and the progress meter match the work.`;
}
