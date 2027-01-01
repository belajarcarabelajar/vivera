import fs from 'node:fs/promises';
import path from 'node:path';

export function folderStore(folder) {
  const at = (name) => path.join(folder, name);
  return {
    list: async () => (await fs.readdir(folder)).sort(),
    modified: async (name) => (await fs.stat(at(name))).mtime,
    read: (name) => fs.readFile(at(name)),
    write: (name, data) => fs.writeFile(at(name), data),
    append: (name, data) => fs.appendFile(at(name), data),
    rename: (from, to) => fs.rename(at(from), at(to)),
    remove: (name) => fs.rm(at(name)),
  };
}
