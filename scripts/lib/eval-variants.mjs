// scripts/lib/eval-variants.mjs
//
// Scenario variants (evals/variants/*.json): copies of a scenario in evals/scenarios/ that
// differ only in wording, so a flip against the base measures wording, not task. Library only:
// scripts/lib/eval-variants.test.mjs applies loadVariants to the checked-in directory, and the
// paid run goes through `bun scripts/eval-run.mjs --scenarios evals/variants` (see
// evals/variants/README.md). No CLI, so no exit codes of its own.
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

// Keys a variant may change freely. prompt may be reworded but not added or removed.
const FREE = new Set(['id', 'variant_of', 'behaviour']);
const WORDED = new Set(['prompt']);

function compareKeys(base, variant, free, where, problems) {
  const keys = new Set([...Object.keys(base), ...Object.keys(variant)]);
  for (const k of [...keys].sort()) {
    if (free.has(k)) continue;
    const name = `${where}${k}`;
    if (!(k in variant)) problems.push(`${name} removed`);
    else if (!(k in base)) problems.push(`${name} added`);
    else if (WORDED.has(k)) continue;
    else if (k === 'turns' && where === '') compareTurns(base.turns, variant.turns, problems);
    else if (!isDeepStrictEqual(base[k], variant[k])) problems.push(`${name} differs from the base`);
  }
}

function compareTurns(baseTurns, variantTurns, problems) {
  if (!Array.isArray(baseTurns) || !Array.isArray(variantTurns) || baseTurns.length !== variantTurns.length) {
    problems.push('turns must have the same count as the base');
    return;
  }
  baseTurns.forEach((t, i) => compareKeys(t ?? {}, variantTurns[i] ?? {}, new Set(), `turns[${i}].`, problems));
}

/** Problems that make `variant` more than a rewording of `base`; an empty list means it is valid. */
export function checkVariant(base, variant) {
  const problems = [];
  const prefix = `${base.id}--`;
  if (variant.id === base.id) problems.push(`id must differ from the base id ${base.id}`);
  else if (typeof variant.id !== 'string' || !variant.id.startsWith(prefix) || variant.id.length === prefix.length) {
    problems.push(`id must be ${prefix}<suffix>, got ${JSON.stringify(variant.id)}`);
  }
  if (variant.variant_of !== base.id) problems.push(`variant_of must name the base id ${base.id}, got ${JSON.stringify(variant.variant_of)}`);
  compareKeys(base, variant, FREE, '', problems);
  return problems;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/** Scenario files that carry variant_of: placed in the gate dir, a variant would join every gate run. */
export function strayVariants(scenariosDir) {
  return fs.readdirSync(scenariosDir).filter((f) => f.endsWith('.json')).sort().filter((f) => {
    try {
      return Object.hasOwn(readJson(path.join(scenariosDir, f)) ?? {}, 'variant_of');
    } catch {
      // Unparseable JSON is the scenario tests' finding, not a stray variant.
      return false;
    }
  });
}

/** [{file, problems}] for every *.json in variantsDir, each checked against scenariosDir/<variant_of>.json. */
export function loadVariants(variantsDir, scenariosDir) {
  if (!fs.existsSync(variantsDir)) return [];
  return fs.readdirSync(variantsDir).filter((f) => f.endsWith('.json')).sort().map((file) => {
    let variant;
    try {
      variant = readJson(path.join(variantsDir, file));
    } catch (err) {
      return { file, problems: [`not valid JSON: ${err.message}`] };
    }
    const of = variant?.variant_of;
    if (typeof of !== 'string' || !of) return { file, problems: ['variant_of is missing'] };
    const baseFile = path.join(scenariosDir, `${path.basename(of)}.json`);
    if (path.basename(of) !== of || !fs.existsSync(baseFile)) {
      return { file, problems: [`variant_of ${of} names no scenario file in ${scenariosDir}`] };
    }
    return { file, problems: checkVariant(readJson(baseFile), variant) };
  });
}
