export function formatReport({ added, updated, unchanged, skipped, dryRun }) {
  const counts = `${added} added, ${updated} updated, ${unchanged} unchanged, ${skipped.length} skipped`;
  return [`${dryRun ? 'DRY RUN: ' : ''}${counts}`, ...skipped.map(({ line, reason }) => `line ${line}: ${reason}`)].join('\n');
}
