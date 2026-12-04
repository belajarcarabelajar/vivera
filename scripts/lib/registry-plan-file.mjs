// scripts/lib/registry-plan-file.mjs
//
// Where a PR-registry session's plan lives. `repo` is the repository of the
// session's branch and PR; `plan_repo` is where its plan file lives when that is
// another repository (a vivera plan driving sessions elsewhere). Entries claimed
// before `repo` was recorded fall back to `fallbackRepo`. `plan_file` is a path
// relative to that repository, and `plan_missing` says why no plan file exists.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { slugify } from './registry-names.mjs';

const planRel = (plan) => path.join('docs', 'code-plan', 'plans', `${plan}.md`);

export function planFileOf(session, fallbackRepo) {
  const rel = session.plan_file ?? planRel(session.plan);
  return path.join(session.plan_repo ?? session.repo ?? fallbackRepo, rel);
}

export function planMissingOf(session) {
  const reason = session.plan_missing;
  return typeof reason === 'string' && reason.trim() ? reason.trim() : null;
}

// At claim time the plan is already written: when it exists only in the vivera
// checkout running the claim, that checkout is the session's plan_repo. The file
// is looked up by the slug the registry records, as planFileOf reads it.
export function planRepoAtClaim({ plan, repoRoot, viveraRoot }) {
  const rel = planRel(slugify(plan, 'plan id'));
  const repo = path.resolve(repoRoot);
  const vivera = path.resolve(viveraRoot);
  if (repo === vivera || existsSync(path.join(repo, rel))) return null;
  return existsSync(path.join(vivera, rel)) ? vivera : null;
}

// A batch plan can drive sessions that each carry their own per-item plan: the
// session claims the batch id, and `<batch date>-<session>.md` holds the item's
// plan. Nothing in the registry links the two, so the close-out loop and the audit
// saw only the batch plan and the item plans stayed open once it closed (measured
// 2026-11-29: social-media #533 to #536). Each such session gets one derived row
// for its item plan, with its own state, so an item plan lands only through its own
// merged session. A file without ultra-plan frontmatter cannot be measured and adds
// no row. Rows are only added; the registry itself is never rewritten.
const isUltraPlan = (text) => {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)/);
  return Boolean(m && /^schema:\s*ultra-plan\/v1\s*$/m.test(m[1]));
};

export function withChildPlans(sessions, fallbackRepo, { exists = existsSync, read = (f) => readFileSync(f, 'utf8') } = {}) {
  const derived = [];
  for (const s of sessions) {
    const date = typeof s.plan === 'string' ? s.plan.match(/^\d{4}-\d{2}-\d{2}/)?.[0] : null;
    if (!date || s.plan_file || typeof s.session !== 'string') continue;
    const id = `${date}-${s.session}`;
    if (id === s.plan) continue;
    const rel = planRel(id);
    const file = path.join(s.plan_repo ?? s.repo ?? fallbackRepo, rel);
    if (!exists(file) || !isUltraPlan(read(file))) continue;
    derived.push({ ...s, plan: id, plan_file: rel, batch_plan: s.plan });
  }
  return [...sessions, ...derived];
}
