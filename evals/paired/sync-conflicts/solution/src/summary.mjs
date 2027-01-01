export function summary({ copied, deleted, conflicts }) {
  const parts = [[copied, 'copied'], [deleted, 'deleted'], [conflicts, conflicts.length === 1 ? 'conflict' : 'conflicts']];
  const said = parts.filter(([ids]) => ids.length > 0).map(([ids, word]) => `${ids.length} ${word}`);
  return said.join(', ') || 'Already up to date';
}
