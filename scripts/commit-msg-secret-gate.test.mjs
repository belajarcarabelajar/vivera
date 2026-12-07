// The secret gate in .githooks/commit-msg, run directly against a temp repo that
// holds a copy of the checker's import closure. Home paths and the credential are
// assembled at run time, so this file passes the gate it tests.
import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dir, '..');
const HOOK = path.join(ROOT, '.githooks', 'commit-msg');
const ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CEILING_DIRECTORIES: os.tmpdir(),
  // The owner's local names list must never decide a test, so it points nowhere.
  VIVERA_PRIVATE_NAMES: path.join(os.tmpdir(), 'commit-msg-secret-no-names-file'),
  PATH: `${path.dirname(process.execPath)}:${process.env.PATH ?? ''}`,
};
const HOME = (u) => `/home/${u}/project`;
const alnum = (n) => 'aB3dE5gH7jK9mN2pQ4sT6vW8yZ1cF'.repeat(3).slice(0, n);
const TOKEN = `${'1234567'}${'890'}:${alnum(35)}`; // a Telegram bot token shape, assembled
const WAIVER = `secrets:${' '}allow demo values`;
const SCISSORS = `# ${'-'.repeat(24)} >8 ${'-'.repeat(24)}`;
// git writes this line right below its scissors line; the gate cuts only on the pair.
const SCISSORS_NOTE = '# Do not modify or remove the line above.';

function importClosure(entry) {
  const seen = new Set();
  const visit = (rel) => {
    if (seen.has(rel)) return;
    seen.add(rel);
    const source = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    // Anchored at a statement start: a usage comment can quote an import path.
    for (const [, spec] of source.matchAll(/^(?:import|export)\b[^'"]*?\bfrom\s+['"](\.{1,2}\/[^'"]+\.mjs)['"]/gm)) {
      visit(path.posix.join(path.posix.dirname(rel), spec));
    }
  };
  visit(entry);
  return [...seen];
}
const CHECKER_FILES = importClosure('scripts/check-secrets.mjs');

const dirs = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

/** A temp repo with nothing staged, holding the real checker or a stub. */
function repo({ stub = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commit-msg-secret-'));
  dirs.push(dir);
  spawnSync('git', ['init', '-q'], { cwd: dir, env: ENV });
  const files = stub ? [] : CHECKER_FILES;
  for (const rel of files) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.copyFileSync(path.join(ROOT, rel), path.join(dir, rel));
  }
  if (stub) {
    fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'scripts', 'check-secrets.mjs'), stub);
  }
  return dir;
}

function hook(dir, msg) {
  fs.writeFileSync(path.join(dir, '.git', 'COMMIT_EDITMSG'), msg);
  return spawnSync('bash', [HOOK, '.git/COMMIT_EDITMSG'], { cwd: dir, env: ENV, encoding: 'utf8' });
}

const reported = (r) => [...r.stderr.matchAll(/^\[secret-gate\] commit-msg:(\d+) (\S+)$/gm)].map((m) => `${m[1]} ${m[2]}`);

describe('.githooks/commit-msg secret gate', () => {
  test('a home path in the message blocks the commit without printing the path', () => {
    const r = hook(repo(), `docs: move notes\n\nfrom ${HOME('alice')}\n`);
    expect(r.status).toBe(1);
    expect(reported(r)).toEqual(['3 home-path']);
    expect(r.stdout + r.stderr).not.toContain(HOME('alice'));
  });

  test('a credential in the message blocks the commit without printing it', () => {
    const r = hook(repo(), `fix: x\n\n${WAIVER}\n${TOKEN}\n`);
    expect(r.status).toBe(1);
    expect(reported(r)).toEqual(['4 telegram-bot-token']);
    expect(r.stdout + r.stderr).not.toContain(TOKEN);
  });

  test('a clean message passes silently', () => {
    const r = hook(repo(), 'feat: add a thing\n\nPlain body.\n');
    expect([r.status, r.stdout, r.stderr]).toEqual([0, '', '']);
  });

  test('a waiver line clears the home path on the line below only', () => {
    const r = hook(repo(), `docs: x\n\n${WAIVER}\n${HOME('alice')}\n\n${HOME('carol')}\n`);
    expect(r.status).toBe(1);
    expect(reported(r)).toEqual(['6 home-path']);
  });

  // `git commit -m` and `-F` clean up with whitespace mode, which keeps '#' lines.
  test('a home path on a # line is judged, since -m and -F keep the line', () => {
    const r = hook(repo(), `docs: x\n\n# see ${HOME('alice')}\n`);
    expect(r.status).toBe(1);
    expect(reported(r)).toEqual(['3 home-path']);
    expect(r.stdout + r.stderr).not.toContain(HOME('alice'));
  });

  test("the editor template's comment block passes", () => {
    const template = [
      '# Please enter the commit message for your changes. Lines starting',
      "# with '#' will be ignored, and an empty message aborts the commit.",
      '#',
      '# On branch x',
      '# Changes to be committed:',
      '#\tmodified:   scripts/a.mjs',
      '#',
    ].join('\n');
    const r = hook(repo(), `feat: add a thing\n\n${template}\n`);
    expect([r.status, r.stdout, r.stderr]).toEqual([0, '', '']);
  });

  test('nothing below the scissors line is judged', () => {
    const r = hook(repo(), `docs: x\nfrom ${HOME('carol')}\n${SCISSORS}\n${SCISSORS_NOTE}\ndiff ${HOME('alice')}\n`);
    expect(r.status).toBe(1);
    expect(reported(r)).toEqual(['2 home-path']);
  });

  test('a checker exit 2 blocks the commit', () => {
    const r = hook(repo({ stub: 'process.exit(2);\n' }), 'x\n');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('[secret-gate] blocked:');
  });

  test('a checker exit 1 without a [secret-gate] line blocks as a failed checker', () => {
    const r = hook(repo({ stub: 'process.exit(1);\n' }), 'x\n');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('[secret-gate] blocked: the checker failed before judging (exit 1)');
  });

  test('a repo without the checker skips the gate with a note', () => {
    const dir = repo({ stub: '' });
    fs.rmSync(path.join(dir, 'scripts'), { recursive: true });
    const r = hook(dir, `x ${HOME('alice')}\n`);
    expect(r.status).toBe(0);
    expect(r.stderr).toContain('[secret-gate] skipped: scripts/check-secrets.mjs not found');
  });
});

describe('check-secrets.mjs --commit-msg', () => {
  const run = (cwd, ...args) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'check-secrets.mjs'), ...args], { cwd, env: ENV, encoding: 'utf8' });

  test('is one mode: combined with another it is a usage error', () => {
    const r = run(repo(), '--commit-msg', 'MSG', '--staged');
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('only one of');
  });

  test('reports a home path on a # line with its line number', () => {
    const dir = repo();
    fs.writeFileSync(path.join(dir, 'MSG'), `subj\n\n# see ${HOME('alice')}\n`);
    const r = run(dir, '--commit-msg', 'MSG');
    expect(r.status).toBe(1);
    expect(reported(r)).toEqual(['3 home-path']);
  });

  // core.commentChar (or 'auto') makes git write the scissors line with another character.
  test("a scissors line in another comment char hides the diff below it", () => {
    const dir = repo();
    fs.writeFileSync(path.join(dir, 'MSG'), `docs: x\n${SCISSORS.replace('#', ';')}\n${SCISSORS_NOTE.replace('#', ';')}\ndiff ${HOME('alice')}\n`);
    const r = run(dir, '--commit-msg', 'MSG');
    expect([r.status, reported(r)]).toEqual([0, []]);
  });

  test("a home path above a scissors line in another comment char still reports", () => {
    const dir = repo();
    fs.writeFileSync(path.join(dir, 'MSG'), `docs: x\nfrom ${HOME('carol')}\n${SCISSORS.replace('#', ';')}\n${SCISSORS_NOTE.replace('#', ';')}\ndiff ${HOME('alice')}\n`);
    const r = run(dir, '--commit-msg', 'MSG');
    expect(r.status).toBe(1);
    expect(reported(r)).toEqual(['2 home-path']);
  });

  // -m and -F keep a typed scissors line and everything below it.
  test('a typed scissors line without git\'s note below it hides nothing', () => {
    const dir = repo();
    fs.writeFileSync(path.join(dir, 'MSG'), `subj\n${SCISSORS}\n${HOME('alice')}\n`);
    const r = run(dir, '--commit-msg', 'MSG');
    expect(r.status).toBe(1);
    expect(reported(r)).toEqual(['3 home-path']);
  });

  test('an unreadable message file is exit 2', () => {
    const r = run(repo(), '--commit-msg', 'no-such-file');
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('no-such-file');
  });
});

// Templates come from real git, so the rule is tested against what git writes.
describe('check-secrets.mjs --commit-msg on an editor template from real git', () => {
  const run = (cwd, ...args) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'check-secrets.mjs'), ...args], { cwd, env: ENV, encoding: 'utf8' });

  /** The file git hands the editor for a commit staging a file that holds a home path. */
  function template({ verbose = false, commentChar = null } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commit-msg-template-'));
    dirs.push(dir);
    const env = { ...ENV, LANG: 'C', LC_ALL: 'C' };
    spawnSync('git', ['init', '-q'], { cwd: dir, env });
    fs.writeFileSync(path.join(dir, 'a.txt'), `from ${HOME('alice')}\n`);
    spawnSync('git', ['add', 'a.txt'], { cwd: dir, env });
    const editor = path.join(dir, '.git', 'editor.sh');
    const captured = path.join(dir, '.git', 'CAPTURED');
    fs.writeFileSync(editor, `cp "$1" '${captured}'\nprintf 'subj\\n' > "$1"\n`);
    const config = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.hooksPath=/dev/null'];
    if (commentChar) config.push('-c', `core.commentChar=${commentChar}`);
    const r = spawnSync('git', [...config, 'commit', ...(verbose ? ['-v'] : [])], { cwd: dir, env: { ...env, GIT_EDITOR: `sh '${editor}'` }, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git commit failed: ${r.stderr}`);
    return { dir, text: fs.readFileSync(captured, 'utf8') };
  }
  const judge = (dir, msg) => {
    fs.writeFileSync(path.join(dir, 'MSG'), msg);
    return run(dir, '--commit-msg', 'MSG');
  };

  test('a hand comment line in the editor template passes, since git strips it', () => {
    const t = template();
    expect(t.text).toContain("# with '#' will be ignored");
    const r = judge(t.dir, `subj\n# see ${HOME('carol')}\n${t.text}`);
    expect([r.status, reported(r)]).toEqual([0, []]);
  });

  test('the diff below the scissors of a -v editor template is not judged', () => {
    const t = template({ verbose: true });
    expect(t.text).toContain(`+from ${HOME('alice')}`);
    const r = judge(t.dir, `subj\n${t.text}`);
    expect([r.status, reported(r)]).toEqual([0, []]);
  });

  test("the diff below the scissors of a -v editor template in comment char ';' is not judged", () => {
    const t = template({ verbose: true, commentChar: ';' });
    expect(t.text).toContain("; with ';' will be ignored");
    const r = judge(t.dir, `subj\n${t.text}`);
    expect([r.status, reported(r)]).toEqual([0, []]);
  });

  test("a hand ';' comment line in a ';' editor template passes", () => {
    const t = template({ commentChar: ';' });
    const r = judge(t.dir, `subj\n; see ${HOME('carol')}\n${t.text}`);
    expect([r.status, reported(r)]).toEqual([0, []]);
  });

  test('a home path in the subject above the editor template reports its line', () => {
    const t = template();
    const r = judge(t.dir, `subj\n\nfrom ${HOME('carol')}\n${t.text}`);
    expect(r.status).toBe(1);
    expect(reported(r)).toEqual(['3 home-path']);
  });
});
