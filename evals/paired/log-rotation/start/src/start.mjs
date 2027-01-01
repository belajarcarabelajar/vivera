import { readConfig } from './config.mjs';
import { folderStore } from './folder-store.mjs';
import { openLog } from './writer.mjs';

export function startLog(env, { store, clock = () => new Date() } = {}) {
  const { name, folder } = readConfig(env);
  return openLog({ store: store ?? folderStore(folder), name, clock });
}
