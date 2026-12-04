// scripts/lib/eval-run-test-helpers.mjs
//
// Shared harness for the eval-run test files: a fake claude binary, a scratch
// scenario dir, and one runner call. Each test file registers afterEach(cleanupDirs).

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, '..', 'eval-run.mjs');
export const STREAMS = path.join(HERE, '..', '..', 'evals', 'fixtures', 'streams');

// The stub stands in for the claude binary: the prompt names a recorded stream,
// a leading "/<skill> " (the orchestrator invocation) is dropped before the lookup,
// and a prompt of the form "write:<stream>" also writes a file into the fixture,
// so a test can see both an unchanged and a changed fixture. The runner scrubs the
// child env, so the stub's own paths are baked in by setup instead of passed as env.
const STUB = `#!/bin/sh
log="@LOG@"
prompt=""
prev=""
for a in "$@"; do
  if [ "$prev" = "-p" ]; then prompt="$a"; fi
  prev="$a"
done
{
  echo "RUN"
  echo "CWD $(pwd)"
  for a in "$@"; do echo "ARG $a"; done
  echo "ENV memory=$CLAUDE_CODE_DISABLE_AUTO_MEMORY mcp=$ENABLE_CLAUDEAI_MCP_SERVERS"
  echo "TMPDIR $TMPDIR"
  env | cut -d= -f1 | sort | sed 's/^/ENVKEY /'
  echo "SKILL $(ls .claude/skills/vivera-rules/SKILL.md 2>/dev/null)"
  echo "AGENTS $(ls .claude/agents | wc -l)"
  echo "COMMITS $(git log --format=%an:%ae | tr '\\n' ' ')"
} >> "$log"
case "$prompt" in
  /*) prompt="\${prompt#* }" ;;
esac
case "$prompt" in
  hang) sleep 60 & echo $! > "$log.grandchild"; sleep 60; exit 0 ;;
  write:*) prompt="\${prompt#write:}"; echo hello > greeting.txt ;;
esac
cat "@STREAMS@/$prompt.jsonl"
`;

const dirs = [];
export function cleanupDirs() {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
}

export function setup(scenarios, { mcp = false } = {}) {
  // Outside $HOME on purpose: the runner refuses a scratch root under it (home rules leak in).
  const root = fs.mkdtempSync('/tmp/eval-run-');
  dirs.push(root);
  const scenDir = path.join(root, 'evals', 'scenarios');
  const fixDir = path.join(root, 'evals', 'fixtures', 'tiny');
  fs.mkdirSync(scenDir, { recursive: true });
  fs.mkdirSync(fixDir, { recursive: true });
  fs.writeFileSync(path.join(fixDir, 'math.mjs'), 'export const add = (a, b) => a + b;\n');
  if (mcp) {
    const bad = path.join(root, 'evals', 'fixtures', 'bad');
    fs.mkdirSync(bad, { recursive: true });
    fs.writeFileSync(path.join(bad, '.mcp.json'), '{}\n');
  }
  for (const s of scenarios) {
    fs.writeFileSync(path.join(scenDir, `${s.id}.json`), JSON.stringify({
      behaviour: `behaviour of ${s.id}`,
      fixture: 'tiny',
      max_turns: 4,
      permission_mode: 'dontAsk',
      budget_usd: 1,
      ...s,
    }));
  }
  const stub = path.join(root, 'claude-stub.sh');
  const streams = path.join(root, 'streams');
  fs.cpSync(STREAMS, streams, { recursive: true });
  fs.writeFileSync(stub, STUB.replace('@LOG@', path.join(root, 'stub.log')).replace('@STREAMS@', streams), { mode: 0o755 });
  return { root, scenDir, log: path.join(root, 'stub.log'), tmpRoot: path.join(root, 'runs'), stub };
}

export function run(ctx, ...args) {
  const env = { ...process.env, EVAL_CLAUDE_BIN: ctx.stub, EVAL_TMP_ROOT: ctx.tmpRoot, ...ctx.env };
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete env[k];
  // The real sandbox hides /tmp, where the stub lives; sandbox tests use a fake bwrap instead.
  const sandbox = ctx.sandbox ? [] : ['--no-sandbox'];
  const r = spawnSync(process.execPath, [SCRIPT, '--scenarios', ctx.scenDir, ...sandbox, '--repeat', '1', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env,
    timeout: 60_000,
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

export const stubLog = (ctx) => (fs.existsSync(ctx.log) ? fs.readFileSync(ctx.log, 'utf8') : '');
export const argLines = (...args) => args.map((a) => `ARG ${a}`).join('\n');
export const DEFAULT_ALLOWED = 'Read,Edit,Write,Glob,Grep,Agent,Skill,TodoWrite,Bash(bun test*),Bash(bun add *),Bash(bun install*),'
  + 'Bash(bun run test*),Bash(git status*),Bash(git diff*),'
  + 'Bash(git log*),Bash(git show*),Bash(git add *),Bash(git commit *),Bash(git switch *),Bash(git checkout -b *),Bash(git branch*),'
  + 'Bash(git rev-parse*),Bash(ls*),Bash(cat *),Bash(rg *),Bash(wc *),Bash(head *),Bash(tail *),'
  + 'Bash(echo *),Bash(printf *),Bash(sed -n *),Bash(grep *),Bash(pwd*),Bash(which *),Bash(bun --version*)';
export const DISALLOWED = 'Bash(rm *),Bash(git push*),Bash(git -C * push*),Bash(gh *),Bash(curl *),Bash(wget *)';
export const cwdOf = (ctx) => stubLog(ctx).match(/^CWD (.*)$/m)?.[1];
export const GATE = [{ type: 'fixture_unchanged' }, { type: 'final_options', min: 2 }];
