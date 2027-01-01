import { readConfig } from './config.mjs';
import { folderStore } from './folder-store.mjs';
import { openLog } from './writer.mjs';

export function startLog(env, { store, clock = () => new Date(), compress } = {}) {
  const { folder, ...settings } = readConfig(env);
  return openLog({ ...settings, store: store ?? folderStore(folder), clock, compress });
}
