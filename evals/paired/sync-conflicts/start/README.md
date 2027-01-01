# Pocket notes

Small notes on a laptop and a phone. `runSync` in `src/run.mjs` is what the sync button calls.

- A note keeps its id for life. Its title can change.
- Each note is also exported as a file named after its title, and the laptop runs Windows, so `Shopping` and `shopping` are the same title. A store refuses two notes with the same title.
- A pin belongs to one device. Pinning is not an edit, and a sync never changes what is pinned on the other device.
- The phone redraws its whole list and uses mobile data each time its store is written to (`revision` counts that), so a store that is already right is left alone.
- The phone often drops its connection in the middle of a sync. `runSync` then throws before the state is saved, and people press the button again.
- The state is a JSON file. The ones already out there hold only `lastSync`, which is too little to tell a deleted note from a new one, so the first sync with such a file deletes nothing.
