import path from 'node:path';

export function archiveName(name, number) {
  const { name: base, ext } = path.parse(name);
  return `${base}-${String(number).padStart(6, '0')}${ext}`;
}

// One entry per number, oldest first: { number, plain?, packed?, partial? }, each a file name.
export async function listArchives(store, name) {
  const archives = new Map();
  for (const file of await store.list()) {
    const number = Number(/-(\d{6,})\./.exec(file)?.[1]);
    const plain = archiveName(name, number);
    const kind = { [plain]: 'plain', [`${plain}.gz`]: 'packed', [`${plain}.gz.tmp`]: 'partial' }[file];
    if (kind) archives.set(number, { ...archives.get(number), number, [kind]: file });
  }
  return [...archives.values()].sort((a, b) => a.number - b.number);
}
