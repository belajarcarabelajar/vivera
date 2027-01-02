// scripts/lib/registry-order.mjs
//
// Merge order and conflict surface of the PR registry, moved out of
// scripts/pr-registry.mjs (size gate, 2026-12-03); pr-registry.mjs re-exports both.

import { slugify } from './registry-names.mjs';
import { withoutRequest } from './registry-request.mjs';

// Mirrors pr-registry.mjs: merged and closed are the terminal states.
const TERMINAL_STATE = 'merged';
const TERMINAL_STATES = [TERMINAL_STATE, 'closed'];

// Topological order over the recorded `depends_on` graph, restricted to the
// sessions that actually need merging. Ties break on session name so the same
// registry always produces the same order; a timestamp tiebreak would make the
// plan unreproducible and two runs of the same registry would disagree.
//
// Sessions that are not ready are omitted rather than blocking: that is the
// plan's own blast-radius rule applied to merges, where an independent session
// waiting on nothing should still be able to land.
export function mergeOrder(registry, { only = null } = {}) {
  const wanted = only ? new Set(only.map((s) => slugify(s, 'session filter'))) : null;
  const inScope = registry.sessions.filter((s) => {
    if (TERMINAL_STATES.includes(s.state)) return false;
    if (wanted && !wanted.has(s.session)) return false;
    return true;
  });

  const byName = new Map(inScope.map((s) => [s.session, s]));
  const ordered = [];
  const placed = new Set();
  const visiting = new Set();

  const visit = (name, trail) => {
    if (placed.has(name)) return;
    if (visiting.has(name)) {
      throw new Error(`dependency cycle among sessions: ${[...trail, name].join(' -> ')}. A cycle cannot be merged in any order; break it by splitting one session.`);
    }
    const node = byName.get(name);
    // A dependency outside the requested scope is treated as already-landed.
    // Filtering must not manufacture a cycle or a missing-node error.
    if (!node) return;
    visiting.add(name);
    for (const dep of node.depends_on ?? []) visit(dep, [...trail, name]);
    visiting.delete(name);
    placed.add(name);
    ordered.push(node);
  };

  for (const name of [...byName.keys()].sort()) visit(name, []);
  return ordered;
}

// A dry-run report of what the next merge will touch, so the conflict surface is
// known before the first rebase rather than after it.
export function conflictSurface(registry, sessionId) {
  const target = slugify(sessionId, 'session id');
  const node = registry.sessions.find((s) => s.session === target);
  if (!node) throw new Error(`no slot for session "${target}"; claim it first`);

  // Anything already merged can conflict with this session, because the base
  // branch moved after this branch was cut. A closed session did not move the
  // base, so it is not a rebase reason even though it does satisfy a dependency.
  const landed = registry.sessions.filter((s) => s.state === TERMINAL_STATE && s.session !== target);
  // `blocked_by` is this session's own unmerged dependencies, not its
  // dependents. Naming the wrong direction would tell a session to wait on the
  // sessions that are actually waiting on it. A closed dependency is finished:
  // it will never merge, so listing it as blocked would wait forever.
  const resolved = new Set(
    registry.sessions.filter((s) => TERMINAL_STATES.includes(s.state)).map((s) => s.session),
  );
  const pending = (node.depends_on ?? []).filter((d) => !resolved.has(d));

  return {
    session: withoutRequest(node),
    rebase_required: landed.length > 0,
    landed_before_rebase: landed.map((s) => ({ session: s.session, plan: s.plan, merged_at: s.merged_at ?? null })),
    blocked_by: pending,
  };
}
