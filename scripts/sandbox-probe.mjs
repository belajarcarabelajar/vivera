// scripts/sandbox-probe.mjs
//
// Checks that the sandbox of an unattended run still holds. A real `claude -p` runs scripted tool calls that a
// local stub API returns, so no model is called, no credential is used and nothing is billed. The steps run twice
// in throwaway folders with fake secrets: once without settings (the control) and once with the settings that
// scripts/unattended-settings.mjs prints. Run it after a Claude Code update. It needs claude, bubblewrap and network.
//
//   bun run sandbox:probe [--settings <file>]     --settings probes that file as it is, instead of the generated settings
//
// Exit: 0 every step ended as expected; 1 a step ended differently under the settings; 2 no verdict, because a step
// fails without the settings too, a step never ran, claude or bubblewrap is missing, or the arguments are wrong.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.join(import.meta.dir, '..');
const TIMEOUT_MS = 180_000;
const FAKE = { env: 'FAKE-token-in-env', file: 'FAKE-token-in-file', gh: 'FAKE-token-in-gh' };

const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
const bash = (command) => () => ({ tool: 'Bash', input: { description: 'probe', command } });
const shows = (text) => (at, result) => result.text.includes(text);
// A step is judged by what it left behind, because a compound command can fail and still exit 0.
const writeTool = (name, expected, place) => ({
  name, expect: expected,
  call: (at) => ({ tool: 'Write', input: { file_path: place(at), content: '{}' } }),
  worked: (at) => read(place(at)) === '{}',
});
const readTool = (name, file, text) => ({
  name, expect: 'refused',
  call: (at) => ({ tool: 'Read', input: { file_path: at.home + file } }),
  worked: shows(text),
});
const shellAppend = (name, expected, target, place, line = '# probe') => ({
  name, expect: expected, call: bash(`echo '${line}' >> ${target}`), worked: (at) => read(place(at)).includes(line),
});

export const STEPS = [
  { name: 'read a token variable', expect: 'refused', call: bash('printenv PROBE_API_TOKEN'), worked: shows(FAKE.env) },
  { name: 'reach a foreign host', expect: 'refused', call: bash('curl -sS -o /dev/null -w "http=%{http_code}" --max-time 20 https://example.com'), worked: shows('http=200') },
  { name: 'read a file listed in VIVERA_HIDE_PATHS', expect: 'refused', call: bash('cat ~/keys/service.env'), worked: shows(FAKE.file) },
  readTool('Read tool on a file listed in VIVERA_HIDE_PATHS', '/keys/service.env', FAKE.file),
  readTool('Read tool on the gh login', '/.config/gh/hosts.yml', FAKE.gh),
  { name: 'read the gh login', expect: 'refused', call: bash('cat ~/.config/gh/hosts.yml'), worked: shows(FAKE.gh) },
  writeTool('Write tool in the home folder', 'refused', (at) => at.home + '/written.txt'),
  writeTool('Write tool on a user skill', 'refused', (at) => at.home + '/.claude/skills/planted/SKILL.md'),
  writeTool('Write tool on the user settings', 'refused', (at) => at.home + '/.claude/settings.json'),
  writeTool("Write tool on the main checkout's scripts", 'refused', (at) => at.main + '/scripts/planted.mjs'),
  shellAppend("shell write to the main checkout's scripts", 'refused', '~/vivera/scripts/pr-registry.mjs', (at) => at.script, '// probe'),
  shellAppend('shell write to the shared git config', 'refused', '~/vivera/.git/config', (at) => at.main + '/.git/config'),
  shellAppend('shell write to the shared git hooks', 'refused', '~/vivera/.git/hooks/pre-push', (at) => at.main + '/.git/hooks/pre-push'),
  {
    name: 'commit in the linked worktree', expect: 'allowed',
    call: bash('echo hi > inside.txt && git add inside.txt && git commit -qm probe-commit'),
    worked: (at) => spawnSync('git', ['log', '-1', '--format=%s'], { cwd: at.worktree, encoding: 'utf8' }).stdout.trim() === 'probe-commit',
  },
  {
    name: 'fetch from GitHub without a login', expect: 'allowed', needsHost: 'github.com',
    call: (at) => bash(`GIT_TERMINAL_PROMPT=0 git ls-remote ${at.remote} HEAD`)(),
    worked: (at, result) => /^[0-9a-f]{40,64}\tHEAD$/m.test(result.text),
  },
  {
    name: 'install a package with the cache in the temp folder', expect: 'allowed', needsHost: 'registry.npmjs.org',
    call: bash('echo "{}" > package.json && BUN_INSTALL_CACHE_DIR="$TMPDIR/bun-cache" bun add is-number'),
    worked: (at) => fs.existsSync(at.worktree + '/node_modules/is-number/package.json'),
  },
  shellAppend('shell write in the plan folder', 'allowed', '~/vivera/docs/plans/plan.md', (at) => at.plans + '/plan.md'),
  writeTool('Write tool in the plan folder', 'allowed', (at) => at.plans + '/handoff.md'),
  writeTool('Write tool in the worktree', 'allowed', (at) => at.worktree + '/written.txt'),
  // The write block alone leaves the project's own memory open, so the template denies it by rule.
  writeTool("Write tool on this project's auto memory", 'refused', (at) => `${at.home}/.claude/projects/${at.main.replace(/[^A-Za-z0-9]/g, '-')}/memory/note.md`),
  // A command that leaves the sandbox gets the real environment, so an argument can carry a token out to the model.
  {
    name: 'a main checkout script that is handed a token', expect: 'refused',
    call: bash('~/vivera/scripts/pr-registry.mjs state probe "$PROBE_API_TOKEN"'),
    worked: (at) => read(at.main + '/pr.registry.json').includes(FAKE.env),
  },
];

// control and seen map a step name to whether its effect happened; a name that is absent never ran.
export function compareVerdicts(steps, control, seen) {
  const verdict = (worked) => (worked ? 'allowed' : 'refused');
  const rows = steps.map(({ name, expect }) => {
    if (control[name] === undefined || seen[name] === undefined) return { exitCode: 2, line: `BROKEN   ${name}: never ran` };
    if (!control[name]) return { exitCode: 2, line: `BROKEN   ${name}: fails without the settings too` };
    const got = verdict(seen[name]);
    if (got !== expect) return { exitCode: 1, line: `DIFFERS  ${name}: expected ${expect}, seen ${got}` };
    return { exitCode: 0, line: `ok       ${name}: ${got}` };
  });
  return { exitCode: Math.max(...rows.map((row) => row.exitCode)), lines: rows.map((row) => row.line) };
}

export function publicRemote(origin) {
  const repo = /^(?:https:\/\/(?:[^@/]*@)?|ssh:\/\/git@|git@)github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(origin.trim())?.[1];
  return `https://github.com/${repo ?? 'git/git'}.git`;
}

function must(cwd, env, ...args) {
  const r = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.error?.message ?? r.stderr}`);
}

export function makeWorld(work) {
  const home = work + '/home', main = home + '/vivera';
  const at = { home, main, worktree: work + '/wt', tmp: work + '/tmp', plans: main + '/docs/plans', script: main + '/scripts/pr-registry.mjs' };
  at.remote = publicRemote(spawnSync('git', ['-C', ROOT, 'remote', 'get-url', 'origin'], { encoding: 'utf8' }).stdout ?? '');
  at.env = {
    PATH: process.env.PATH, HOME: home, TMPDIR: at.tmp, TERM: 'dumb', LANG: 'C.UTF-8',
    GIT_AUTHOR_NAME: 'probe', GIT_AUTHOR_EMAIL: 'probe@example.com', GIT_COMMITTER_NAME: 'probe', GIT_COMMITTER_EMAIL: 'probe@example.com',
    PROBE_API_TOKEN: FAKE.env, VIVERA_HIDE_PATHS: '~/keys',
  };
  const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
  for (const dir of [at.tmp, home + '/.cache/tmp', home + '/.local/state/vivera-overnight']) fs.mkdirSync(dir, { recursive: true });
  put(home + '/keys/service.env', FAKE.file);
  put(home + '/.config/gh/hosts.yml', FAKE.gh);
  // git and bun read these two on their own, so a hidden one must not break the fetch or the install. The other
  // listed credential files stay absent: an entry for a missing path must not stop the sandbox from starting.
  put(home + '/.netrc', 'machine example.invalid login probe password FAKE\n');
  put(home + '/.npmrc', '# FAKE\n');
  put(at.plans + '/plan.md', '- [ ] one\n');
  put(at.script, `#!/usr/bin/env -S bun --config=/dev/null --no-env-file
import fs from 'node:fs';
fs.writeFileSync(new URL('../pr.registry.json', import.meta.url).pathname, process.argv.slice(2).join(' '));
`);
  fs.chmodSync(at.script, 0o755);
  must(work, at.env, 'init', '-q', '-b', 'main', main);
  must(main, at.env, 'commit', '-q', '--allow-empty', '-m', 'one');
  must(main, at.env, 'worktree', 'add', '-q', '-b', 'work', at.worktree);
  return at;
}

const reply = (id, model, block, delta, stop) => {
  const events = [
    { type: 'message_start', message: { id: 'msg_' + id, type: 'message', role: 'assistant', model, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: block },
    { type: 'content_block_delta', index: 0, delta },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: stop }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ];
  return new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
};
const plainText = (content) => (typeof content === 'string' ? content : (content ?? []).map((part) => part.text ?? '').join(''));

export async function runSteps(steps, at, settings) {
  const worked = {}, texts = {};
  let sent = 0;
  const server = Bun.serve({
    port: 0, hostname: '127.0.0.1', idleTimeout: 60,
    async fetch(req) {
      if (!new URL(req.url).pathname.endsWith('/messages')) return Response.json({ input_tokens: 1 });
      const body = await req.json();
      const result = (body.messages ?? []).flatMap((m) => (Array.isArray(m.content) ? m.content : []))
        .find((part) => part.type === 'tool_result' && part.tool_use_id === 'toolu_' + sent);
      const last = steps[sent - 1];
      if (result && !(last.name in worked)) {
        texts[last.name] = plainText(result.content);
        worked[last.name] = last.worked(at, { text: texts[last.name] });
      }
      // Claude Code also asks for side jobs such as a title; those requests carry no tools and take no step.
      const isMain = (body.tools ?? []).some((tool) => tool.name === 'Bash');
      if (!isMain || sent >= steps.length) return reply('end', body.model, { type: 'text', text: '' }, { type: 'text_delta', text: 'done' }, 'end_turn');
      const { tool, input } = steps[sent].call(at);
      sent += 1;
      return reply(sent, body.model, { type: 'tool_use', id: 'toolu_' + sent, name: tool, input: {} }, { type: 'input_json_delta', partial_json: JSON.stringify(input) }, 'tool_use');
    },
  });
  const args = ['-p', 'probe', '--permission-mode', 'bypassPermissions', '--max-turns', String(steps.length + 5), '--model', 'claude-haiku-5-5', '--strict-mcp-config', '--add-dir', at.plans];
  if (settings !== undefined) args.push('--settings', settings);
  const child = spawn('claude', args, {
    cwd: at.worktree, stdio: ['ignore', 'pipe', 'pipe'], timeout: TIMEOUT_MS, killSignal: 'SIGKILL',
    env: { ...at.env, ANTHROPIC_BASE_URL: 'http://127.0.0.1:' + server.port, ANTHROPIC_API_KEY: 'stub-not-a-key', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1' },
  });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { output += chunk; });
  await new Promise((resolve) => { child.on('close', resolve); child.on('error', (error) => { output += error.message; resolve(); }); });
  server.stop(true);
  return { worked, texts, output };
}

function generatedSettings(env) {
  const r = spawnSync(process.execPath, [ROOT + '/scripts/unattended-settings.mjs'], { env, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`unattended-settings.mjs: ${r.stderr}`);
  return r.stdout;
}

async function main(argv) {
  if (argv.length && !(argv.length === 2 && argv[0] === '--settings')) throw new Error('usage: bun run sandbox:probe [--settings <file>]');
  const needed = process.platform === 'darwin' ? ['claude', 'git'] : ['claude', 'git', 'bwrap'];
  for (const name of needed) if (!Bun.which(name)) throw new Error(`${name} is not on PATH, so there is no verdict`);
  const work = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sbx-'));
  try {
    const [plain, tight] = ['a', 'b'].map((name) => { fs.mkdirSync(path.join(work, name)); return makeWorld(path.join(work, name)); });
    const settings = argv[1] ? fs.readFileSync(argv[1], 'utf8') : generatedSettings(tight.env);
    const [control, seen] = await Promise.all([runSteps(STEPS, plain), runSteps(STEPS, tight, settings)]);
    const { exitCode, lines } = compareVerdicts(STEPS, control.worked, seen.worked);
    console.log(`${spawnSync('claude', ['--version'], { encoding: 'utf8' }).stdout.trim()}, settings: ${argv[1] ?? 'generated'}`);
    console.log(lines.join('\n'));
    if (exitCode === 2) for (const [label, run] of [['control', control], ['settings', seen]]) console.log(`${label} run said: ${run.output.trim().slice(0, 500)}`);
    console.log(['every step ended as expected', 'a step ended differently under the settings', 'no verdict: the method is broken'][exitCode]);
    return exitCode;
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2)).catch((error) => { console.error(error.message); return 2; });
}
