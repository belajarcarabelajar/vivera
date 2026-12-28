#!/usr/bin/env -S bun --config=/dev/null --no-env-file
// scripts/unattended-settings.mjs
//
// Prints the settings of a sandboxed unattended run as one JSON object: templates/unattended-settings.json,
// plus a deny entry for every environment variable whose name looks like a secret, plus one for each path in
// VIVERA_HIDE_PATHS (colon separated, absolute or starting with ~/). The sandbox hides a path from shell commands
// only, so each hidden path gets a Read rule too. Claude Code accepts exact variable names
// only, no pattern, so the list is built at launch. Names are printed, values never.
//
//   S=$(~/vivera/scripts/unattended-settings.mjs) && claude --settings "$S" --add-dir <folder that holds the plan>
//
// Exit: 0 printed; 2 a path in VIVERA_HIDE_PATHS is relative (nothing is printed, so no run starts without it).

import fs from 'node:fs';
import path from 'node:path';

const TEMPLATE = path.join(import.meta.dir, '..', 'templates', 'unattended-settings.json');
const SECRET_NAME = /TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|API_?KEY|PRIVATE_KEY|ACCESS_KEY|DATABASE_URL|DSN/i;
// The only names the setting accepts. The rest are mostly exported shell functions (BASH_FUNC_x%%).
const VALID_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export class UsageError extends Error {}

export function unattendedSettings(template, env) {
  const hidden = (env.VIVERA_HIDE_PATHS ?? '').split(':').filter(Boolean);
  const relative = hidden.find((entry) => !/^~?\//.test(entry));
  if (relative) throw new UsageError(`VIVERA_HIDE_PATHS: "${relative}" is not an absolute path or a path that starts with ~/`);
  const deny = (key) => (value) => ({ [key]: value, mode: 'deny' });
  const names = Object.keys(env).filter((name) => SECRET_NAME.test(name) && VALID_NAME.test(name)).sort();
  const settings = structuredClone(template);
  settings.sandbox.credentials.files.push(...hidden.map(deny('path')));
  settings.sandbox.credentials.envVars = names.map(deny('name'));
  // In a permission rule one leading slash means the settings folder, two mean the root.
  const rules = settings.sandbox.credentials.files.map((file) => file.path.replace(/\/+$/, '').replace(/^\/+/, '//'));
  settings.permissions.deny.push(...rules.flatMap((rule) => [`Read(${rule})`, `Read(${rule}/**)`]));
  return settings;
}

if (import.meta.main) {
  try {
    console.log(JSON.stringify(unattendedSettings(JSON.parse(fs.readFileSync(TEMPLATE, 'utf8')), process.env)));
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.error(error.message);
    process.exitCode = 2;
  }
}
