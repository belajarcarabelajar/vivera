import { differs, mergeNote, numberTitles } from './merge.mjs';

function changesFor(current, merged) {
  const put = [];
  for (const note of merged.values()) {
    const own = current.get(note.id);
    if (!own || differs(note, own) || note.editedAt !== own.editedAt) put.push({ ...note, pinned: own?.pinned ?? false });
  }
  return { put, remove: [...current.keys()].filter((id) => !merged.has(id)) };
}

export function sync({ laptop, phone, state, clock, dryRun = false }) {
  const [onLaptop, onPhone] = [laptop, phone].map((store) => new Map(store.all().map((note) => [note.id, note])));
  const merged = new Map();
  const copies = [];
  const deleted = [];
  const conflicts = [];
  for (const id of [...new Set([...onLaptop.keys(), ...onPhone.keys()])].sort()) {
    const { note, conflict, lost } = mergeNote(state.notes?.[id], onLaptop.get(id), onPhone.get(id));
    if (note) merged.set(id, note);
    else deleted.push(id);
    if (conflict) conflicts.push(id);
    // The time in the id keeps an earlier copy safe, and makes a repeated sync find this one again.
    if (lost) copies.push({ ...lost, id: `${id}-conflict-${lost.editedAt}`, title: `${note.title} (conflict)` });
  }
  for (const copy of copies) if (!merged.has(copy.id)) merged.set(copy.id, copy);
  numberTitles([...merged.values()], onLaptop);

  const changes = [[laptop, changesFor(onLaptop, merged)], [phone, changesFor(onPhone, merged)]];
  const copied = [...new Set(changes.flatMap(([, { put }]) => put.map(({ id }) => id)))].sort();
  if (dryRun) return { copied, deleted, conflicts, state };
  for (const [store, batch] of changes) if (batch.put.length + batch.remove.length > 0) store.write(batch);
  const notes = Object.fromEntries([...merged].map(([id, { title, body }]) => [id, { title, body }]));
  return { copied, deleted, conflicts, state: { ...state, lastSync: clock(), notes } };
}
