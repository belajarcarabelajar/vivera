function wholeNumber(env, key, fallback) {
  const raw = env[key] || String(fallback);
  if (!/^0*[1-9]\d*$/.test(raw)) throw new Error(`${key} must be a whole number above zero, got "${raw}"`);
  return Number(raw);
}

export function readConfig(env) {
  return {
    name: env.LOG_NAME || 'app.log',
    folder: env.LOG_FOLDER || 'logs',
    maxBytes: wholeNumber(env, 'LOG_MAX_BYTES', 1_048_576),
    maxAgeHours: wholeNumber(env, 'LOG_MAX_AGE_HOURS', 24),
    maxArchives: wholeNumber(env, 'LOG_MAX_ARCHIVES', 7),
  };
}
