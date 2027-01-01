import { createHash } from 'node:crypto';

const VERSIONS = { clean: 2, totals: 2, render: 2 };

// `cache` has the has, get and set of a Map and holds strings.
export function cached(cache, stage, input, compute) {
  const hash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  const key = `${stage}:${VERSIONS[stage]}:${hash}`;
  if (!cache.has(key)) cache.set(key, JSON.stringify(compute()));
  return JSON.parse(cache.get(key));
}
