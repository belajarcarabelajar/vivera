export function readConfig(env) {
  return { name: env.LOG_NAME || 'app.log', folder: env.LOG_FOLDER || 'logs' };
}
