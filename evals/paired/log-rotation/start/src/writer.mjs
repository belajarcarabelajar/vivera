import { formatLine } from './format.mjs';

export async function openLog({ store, name, clock }) {
  let queue = Promise.resolve();
  return {
    write(level, message) {
      const line = formatLine(clock(), level, message);
      const done = queue.then(() => store.append(name, line));
      queue = done.catch(() => {});
      return done;
    },
  };
}
