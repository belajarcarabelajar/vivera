import { titleKey } from './titles.mjs';

const FIELDS = ['title', 'body'];

export function differs(note, other) {
  return FIELDS.some((field) => note[field] !== other?.[field]);
}

// `base` is the note after the last sync. No note in the result means it was deleted.
export function mergeNote(base, laptop, phone) {
  if (!laptop || !phone) {
    const left = laptop ?? phone;
    return base && !differs(left, base) ? {} : { note: { ...left } };
  }
  const [newer, older] = phone.editedAt > laptop.editedAt ? [phone, laptop] : [laptop, phone];
  const result = { note: { ...newer } };
  for (const field of FIELDS) {
    if (laptop[field] === phone[field]) continue;
    if (laptop[field] === base?.[field]) result.note[field] = phone[field];
    else if (phone[field] === base?.[field]) result.note[field] = laptop[field];
    else {
      result.conflict = true;
      if (field === 'body') result.lost = older;
    }
  }
  return result;
}

// Titles that the laptop already shows stay as they are; a later note with the same one gets a number.
export function numberTitles(notes, onLaptop) {
  const settled = (note) => onLaptop.get(note.id)?.title === note.title;
  const taken = new Set();
  const clashing = [];
  for (const note of [...notes.filter(settled), ...notes.filter((note) => !settled(note))]) {
    if (taken.has(titleKey(note.title))) clashing.push(note);
    taken.add(titleKey(note.title));
  }
  for (const note of clashing) {
    const title = note.title;
    for (let n = 2; taken.has(titleKey(note.title)); n += 1) note.title = `${title} (${n})`;
    taken.add(titleKey(note.title));
  }
}
