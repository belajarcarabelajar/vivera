import { titleKey } from './titles.mjs';

export function createStore() {
  let notes = new Map();
  let revision = 0;

  // All or nothing: titles are compared once the whole batch is in place.
  function write({ put = [], remove = [] }) {
    const next = new Map(notes);
    for (const id of remove) next.delete(id);
    for (const note of put) next.set(note.id, { pinned: false, ...note });
    const titles = new Set();
    for (const { title } of next.values()) {
      if (titles.has(titleKey(title))) throw new Error(`title already used: ${title}`);
      titles.add(titleKey(title));
    }
    notes = next;
    revision += 1;
  }

  return {
    write,
    put: (note) => write({ put: [note] }),
    remove: (id) => write({ remove: [id] }),
    get: (id) => (notes.has(id) ? { ...notes.get(id) } : undefined),
    all: () => [...notes.values()].map((note) => ({ ...note })),
    revision: () => revision,
  };
}
