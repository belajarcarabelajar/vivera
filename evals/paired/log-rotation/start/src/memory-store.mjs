// Same methods as folderStore, for tests. `read` returns a Buffer in both.
export function memoryStore(clock = () => new Date(0)) {
  const files = new Map();
  const find = (name) => {
    if (!files.has(name)) throw new Error(`no such file: ${name}`);
    return files.get(name);
  };
  const put = (name, data) => {
    files.set(name, { data: Buffer.from(data), modified: clock() });
  };
  return {
    list: async () => [...files.keys()].sort(),
    modified: async (name) => find(name).modified,
    read: async (name) => find(name).data,
    write: async (name, data) => put(name, data),
    append: async (name, data) => put(name, Buffer.concat([files.get(name)?.data ?? Buffer.alloc(0), Buffer.from(data)])),
    rename: async (from, to) => {
      files.set(to, find(from));
      files.delete(from);
    },
    remove: async (name) => {
      find(name);
      files.delete(name);
    },
  };
}
