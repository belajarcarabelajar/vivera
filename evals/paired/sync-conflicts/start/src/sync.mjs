export function sync({ laptop, phone, state, clock }) {
  const copied = new Set();
  const copy = (from, to) => {
    for (const note of from.all()) {
      const other = to.get(note.id);
      if (other && other.editedAt >= note.editedAt) continue;
      to.put({ ...note, pinned: other?.pinned ?? false });
      copied.add(note.id);
    }
  };
  copy(laptop, phone);
  copy(phone, laptop);
  return { copied: [...copied].sort(), state: { ...state, lastSync: clock() } };
}
