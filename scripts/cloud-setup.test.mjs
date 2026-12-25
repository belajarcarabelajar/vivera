// scripts/cloud-setup.test.mjs
//
// scripts/cloud-setup.sh runs here against stub apt-get, dpkg-query, npm and cargo commands on PATH,
// so no test installs anything. Whether the real packages install is only shown by a run on a cloud machine.

import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'cloud-setup.sh');
const PINNED_BUN = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).packageManager.replace('bun@', '');

const sandboxes = [];
afterEach(() => {
  for (const dir of sandboxes.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const versionStub = (name, version) => `#!/bin/bash\necho "${name}${version}"\n`;

/** A fake machine: `bin` is on PATH, `packages` lists what dpkg reports, `log` records each install call. */
function machine({ bun = '1.0.0', uid = 0, updateExit = 0, noPackage = '', npmDelivers = PINNED_BUN, mdbookDelivers = '0.5.3', script = SCRIPT } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cloud-setup-test-'));
  sandboxes.push(dir);
  const bin = path.join(dir, 'bin');
  const log = path.join(dir, 'log');
  const packages = path.join(dir, 'packages');
  fs.mkdirSync(bin);
  fs.writeFileSync(log, '');
  fs.writeFileSync(packages, '');
  const stub = (name, body) => fs.writeFileSync(path.join(bin, name), body, { mode: 0o755 });
  stub('id', `#!/bin/bash\necho ${uid}\n`);
  stub('bun', versionStub('', bun));
  stub('dpkg-query', `#!/bin/bash\ngrep -qx -- "\${!#}" "${packages}" && printf installed\n`);
  stub('apt-get', `#!/bin/bash
echo "apt-get $*" >> "${log}"
[ "$1" = update ] && exit ${updateExit}
for arg in "$@"; do [ "$arg" = "${noPackage}" ] && exit 100; done
for arg in "$@"; do
  case "$arg" in
    -*|install) ;;
    *) echo "$arg" >> "${packages}" ;;
  esac
  [ "$arg" = fd-find ] && printf '#!/bin/bash\\necho fdfind\\n' > "${bin}/fdfind" && chmod +x "${bin}/fdfind"
done
exit 0
`);
  stub('npm', `#!/bin/bash\necho "npm $*" >> "${log}"\nprintf '#!/bin/bash\\necho ${npmDelivers}\\n' > "${bin}/bun"\n`);
  stub('cargo', `#!/bin/bash\necho "cargo $* in $PWD" >> "${log}"\nprintf '#!/bin/bash\\necho mdbook v${mdbookDelivers}\\n' > "${bin}/mdbook"\nchmod +x "${bin}/mdbook"\n`);
  // Only these real tools are reachable, so an fd or mdbook of the host does not change a result.
  for (const tool of ['bash', 'sed', 'dirname', 'grep', 'ln', 'chmod']) fs.symlinkSync(Bun.which(tool), path.join(bin, tool));
  const run = (args = [], env = { CLAUDE_CODE_REMOTE: 'true' }) => spawnSync('bash', [script, ...args], {
    encoding: 'utf8',
    env: { PATH: bin, HOME: dir, VIVERA_CLOUD_BIN: bin, ...env },
  });
  const calls = () => fs.readFileSync(log, 'utf8');
  const installed = () => fs.readFileSync(packages, 'utf8').split('\n').filter(Boolean);
  return { dir, bin, run, calls, installed };
}

describe('cloud-setup.sh', () => {
  test('refuses a machine that is not a cloud session', () => {
    const m = machine();
    const r = m.run([], {});
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('--force');
    expect(m.calls()).toBe('');
  });

  test('--force runs where the cloud marker is missing', () => {
    const m = machine();
    expect(m.run(['--force'], {}).status).toBe(0);
    expect(m.installed()).toContain('shellcheck');
  });

  test('installs the base tools and the bun that package.json pins', () => {
    const m = machine();
    expect(m.run().status).toBe(0);
    expect(m.installed().sort()).toEqual(['fd-find', 'rsync', 'shellcheck', 'sqlite3']);
    expect(m.calls()).toContain(`npm install -g bun@${PINNED_BUN}`);
    expect(m.calls()).not.toContain('cargo');
  });

  test('adds only the profiles that were named', () => {
    const m = machine();
    expect(m.run(['--profile', 'mdbook,scan']).status).toBe(0);
    expect(m.calls()).toContain('cargo install mdbook --version 0.5.3 --locked');
    expect(m.installed()).toEqual(expect.arrayContaining(['shellcheck', 'tesseract-ocr', 'tesseract-ocr-ind', 'qrencode']));
    expect(m.installed()).not.toContain('libwebkit2gtk-4.1-dev');
  });

  test('the tauri profile installs the webview headers and the linker', () => {
    const m = machine();
    expect(m.run(['--profile', 'tauri']).status).toBe(0);
    expect(m.installed()).toEqual(expect.arrayContaining(['libwebkit2gtk-4.1-dev', 'libxdo-dev', 'mold']));
  });

  test('a second run installs nothing', () => {
    const m = machine();
    m.run(['--profile', 'mdbook']);
    const before = m.calls();
    expect(m.run(['--profile', 'mdbook']).status).toBe(0);
    expect(m.calls()).toBe(before);
  });

  test('an unknown profile is a usage error that installs nothing', () => {
    const m = machine();
    const r = m.run(['--profile', 'mdbook,nope']);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('nope');
    expect(m.calls()).toBe('');
  });

  test('one package apt cannot install is named alone, and the rest and bun still install', () => {
    const m = machine({ noPackage: 'sqlite3' });
    const r = m.run();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('missing: apt package sqlite3');
    expect(r.stderr).not.toContain('shellcheck');
    expect(m.installed()).toContain('shellcheck');
    expect(m.calls()).toContain('npm install -g bun@');
  });

  test('a failed apt-get update does not stop the install', () => {
    const m = machine({ updateExit: 100 });
    expect(m.run().status).toBe(0);
    expect(m.installed()).toContain('shellcheck');
  });

  test('a bun that is still the old version after the install is a failure', () => {
    const m = machine({ npmDelivers: '1.0.0' });
    const r = m.run();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`missing: bun ${PINNED_BUN} (found: ${path.join(m.bin, 'bun')}, check PATH)`);
  });

  test('an mdbook of another version after the install is a failure', () => {
    const r = machine({ mdbookDelivers: '0.4.0' }).run(['--profile', 'mdbook']);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/missing: mdbook 0\.5\.3 \(found: .*, check PATH\)/);
  });

  test('cargo runs outside the project, so its rust-toolchain.toml does not pick the compiler', () => {
    const m = machine();
    m.run(['--profile', 'mdbook']);
    expect(m.calls()).toMatch(/cargo install mdbook .* in \/\n/);
  });

  test('refuses a user that is not root', () => {
    const m = machine({ uid: 1000 });
    expect(m.run().status).toBe(1);
    expect(m.calls()).toBe('');
  });

  test('CLAUDE_CODE_REMOTE=false is not a cloud session', () => {
    const m = machine();
    expect(m.run([], { CLAUDE_CODE_REMOTE: 'false' }).status).toBe(1);
    expect(m.calls()).toBe('');
  });

  test('links fd to the name Ubuntu gives it', () => {
    const m = machine();
    expect(m.run().status).toBe(0);
    expect(fs.readlinkSync(path.join(m.bin, 'fd'))).toBe(path.join(m.bin, 'fdfind'));
  });

  test('an fd link in a directory off PATH is a failure that says so, on every run', () => {
    const m = machine();
    const linkDir = path.join(m.dir, 'links');
    fs.mkdirSync(linkDir);
    const env = { CLAUDE_CODE_REMOTE: 'true', VIVERA_CLOUD_BIN: linkDir };
    for (const r of [m.run([], env), m.run([], env)]) {
      expect(r.status).toBe(1);
      expect(r.stderr).toContain(`missing: fd (linked in ${linkDir}, check PATH)`);
    }
  });

  test('a copy without a bun pin beside it installs nothing', () => {
    const copy = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cloud-setup-copy-')), 'scripts', 'cloud-setup.sh');
    sandboxes.push(path.dirname(path.dirname(copy)));
    fs.mkdirSync(path.dirname(copy));
    fs.copyFileSync(SCRIPT, copy);
    const m = machine({ script: copy });
    const r = m.run();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('no bun pin');
    expect(m.calls()).toBe('');
  });

  test('an empty profile is a usage error', () => {
    expect(machine().run(['--profile', '']).status).toBe(2);
  });
});
