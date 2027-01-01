export function createNote(store, { id, title, body }, clock) {
  store.put({ id, title, body, editedAt: clock() });
}

export function editNote(store, id, changes, clock) {
  store.put({ ...store.get(id), ...changes, editedAt: clock() });
}

export function pinNote(store, id, pinned) {
  store.put({ ...store.get(id), pinned });
}
