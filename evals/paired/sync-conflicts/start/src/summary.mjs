export function summary({ copied }) {
  return copied.length > 0 ? `${copied.length} copied` : 'Already up to date';
}
