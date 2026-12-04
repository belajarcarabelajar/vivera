// scripts/lib/eval-fingerprint.mjs
//
// A scenario's fingerprint: a hash of its JSON (key order ignored) and of every file in
// its fixture directory. scripts/eval-run.mjs stores it in each record as scenario_sha, so
// a baseline entry taken from another version of the scenario is reported stale instead
// of being compared. The installed skills are left out on purpose: they are what a run measures.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

function canonical(v) {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])]));
  return v;
}

function filesUnder(dir, rel = '') {
  return fs.readdirSync(path.join(dir, rel), { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .flatMap((d) => {
      const r = rel ? `${rel}/${d.name}` : d.name;
      return d.isDirectory() ? filesUnder(dir, r) : [r];
    });
}

export function scenarioFingerprint(scenario, fixturesDir) {
  const h = createHash('sha256');
  h.update(JSON.stringify(canonical(scenario)));
  const dir = path.join(fixturesDir, String(scenario.fixture ?? ''));
  if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
    for (const rel of filesUnder(dir)) {
      h.update(`\0${rel}\0`);
      h.update(fs.readFileSync(path.join(dir, rel)));
    }
  }
  return h.digest('hex').slice(0, 16);
}

// An entry without a fingerprint predates the field and is compared as before.
export function staleIds(baseline, fingerprints) {
  return [...fingerprints].filter(([id, sha]) => {
    const before = baseline.get(id)?.scenario_sha;
    return before != null && before !== sha;
  }).map(([id]) => id);
}
