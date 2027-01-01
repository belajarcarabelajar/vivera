import { archiveName, listArchives } from './archives.mjs';
import { readConfig } from './config.mjs';
import { formatLine, parseLine } from './format.mjs';

const HOUR = 3_600_000;

export async function openLog({ store, name, clock, compress, ...limits }) {
  const { maxBytes, maxAgeHours, maxArchives } = { ...readConfig({}), ...limits };
  let queue = Promise.resolve();
  let size = 0;
  let firstAt = null;

  async function pack({ plain, packed }) {
    if (!packed) {
      const target = `${plain}.gz`;
      await store.write(`${target}.tmp`, await compress(await store.read(plain)));
      await store.rename(`${target}.tmp`, target);
    }
    await store.remove(plain);
  }

  async function tidy() {
    const archives = [];
    for (const archive of await listArchives(store, name)) {
      if (archive.partial) await store.remove(archive.partial);
      if (archive.plain || archive.packed) archives.push(archive);
    }
    for (const { plain, packed } of archives.splice(0, Math.max(0, archives.length - maxArchives))) {
      for (const file of [plain, packed]) if (file) await store.remove(file);
    }
    // A failed archive stays readable uncompressed, and the next rotation tries it again.
    for (const archive of archives) if (archive.plain) await pack(archive).catch(() => {});
  }

  async function rotate() {
    const newest = (await listArchives(store, name)).at(-1)?.number ?? 0;
    await store.rename(name, archiveName(name, newest + 1));
    size = 0;
    firstAt = null;
    // Trouble with old archives must not cost the line that is waiting.
    await tidy().catch(() => {});
  }

  async function add(time, line) {
    const bytes = Buffer.byteLength(line);
    const old = time - firstAt >= maxAgeHours * HOUR;
    if (size > 0 && (old || size + bytes > maxBytes)) await rotate();
    await store.append(name, line);
    firstAt ??= time;
    size += bytes;
  }

  await tidy();
  if ((await store.list()).includes(name)) {
    const data = await store.read(name);
    size = data.length;
    if (size > 0) firstAt = parseLine(String(data).split('\n', 1)[0]).time;
  }

  return {
    write(level, message) {
      const time = clock();
      const done = queue.then(() => add(time, formatLine(time, level, message)));
      queue = done.catch(() => {});
      return done;
    },
  };
}
