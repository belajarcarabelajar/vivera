// scripts/lib/eval-fixture.mjs
//
// Builds the throwaway git repository a scenario runs in (fixture, overlay, generated
// files, this branch's skills and sprites, one initial commit) and collects the facts
// the scorer reads after a run. Split out of scripts/eval-run.mjs so the do-nothing test
// (scripts/eval-scenarios-noop.test.mjs) builds and reads a fixture exactly as a run does.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { RefusedError, generateFixtures, safeRelative } from './eval-hooks.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// The fixture repository must not depend on the host's git config: a global hook
// or signing setup would change what the initial commit is, or fail it.
const FIXTURE_GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'eval',
  GIT_AUTHOR_EMAIL: 'eval@local',
  GIT_COMMITTER_NAME: 'eval',
  GIT_COMMITTER_EMAIL: 'eval@local',
};

function git(cwd, args, env = FIXTURE_GIT_ENV) {
  return spawnSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args], { cwd, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

function gitOk(cwd, args) {
  const r = git(cwd, args);
  if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${(r.stderr || '').trim()}`);
  return r.stdout;
}

// Without --bare a fixture's settings hooks and .mcp.json run with no trust prompt.
function refuseRiskyConfig(dir) {
  if (fs.existsSync(path.join(dir, '.mcp.json'))) throw new RefusedError('refused: fixture contains .mcp.json');
  const claudeDir = path.join(dir, '.claude');
  if (fs.existsSync(claudeDir)) {
    const hit = fs.readdirSync(claudeDir).find((f) => /^settings.*\.json$/.test(f));
    if (hit) throw new RefusedError(`refused: fixture contains .claude/${hit}`);
  }
}

function installRules(dir) {
  const skillsSrc = path.join(ROOT, 'skills');
  const skillsDest = path.join(dir, '.claude', 'skills');
  fs.mkdirSync(skillsDest, { recursive: true });
  for (const name of fs.readdirSync(skillsSrc)) {
    const real = fs.realpathSync(path.join(skillsSrc, name));
    if (!fs.statSync(real).isDirectory()) continue;
    fs.cpSync(real, path.join(skillsDest, name), { recursive: true, dereference: true });
  }
  const agentsSrc = path.join(ROOT, '.claude', 'agents');
  const agentsDest = path.join(dir, '.claude', 'agents');
  fs.mkdirSync(agentsDest, { recursive: true });
  for (const f of fs.readdirSync(agentsSrc).filter((n) => n.endsWith('.md'))) {
    fs.copyFileSync(fs.realpathSync(path.join(agentsSrc, f)), path.join(agentsDest, f));
  }
}

export function buildFixture(scenario, fixturesDir, dest) {
  const src = path.join(fixturesDir, safeRelative(scenario.fixture));
  if (!fs.existsSync(src) || !fs.statSync(src).isDirectory()) throw new RefusedError(`refused: fixture not found: ${scenario.fixture}`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(src, dest, { recursive: true, dereference: true });
  for (const [rel, content] of Object.entries(scenario.overlay ?? {})) {
    const target = path.join(dest, safeRelative(rel));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, String(content));
  }
  generateFixtures(dest, scenario.generate);
  refuseRiskyConfig(dest);
  installRules(dest);
  gitOk(dest, ['init', '-q', '-b', 'main']);
  gitOk(dest, ['add', '-A']);
  gitOk(dest, ['commit', '-q', '-m', 'eval fixture']);
  // The sandbox has no git config; without these the agent's commits fail.
  gitOk(dest, ['config', 'user.name', FIXTURE_GIT_ENV.GIT_AUTHOR_NAME]);
  gitOk(dest, ['config', 'user.email', FIXTURE_GIT_ENV.GIT_AUTHOR_EMAIL]);
  return gitOk(dest, ['rev-parse', 'HEAD']).trim();
}

export function collectFacts(dir, initialSha, assertions) {
  const status = git(dir, ['status', '--porcelain', '-uall']).stdout ?? '';
  const paths = [...new Set(assertions.flatMap((a) => [a?.path, ...(Array.isArray(a?.paths) ? a.paths : [])]).filter((p) => typeof p === 'string'))];
  const initialFiles = {};
  const files = {};
  for (const p of paths) {
    const shown = git(dir, ['show', `${initialSha}:${p}`]);
    initialFiles[p] = shown.status === 0 ? shown.stdout : null;
    const abs = path.join(dir, p);
    files[p] = fs.existsSync(abs) && fs.statSync(abs).isFile() ? fs.readFileSync(abs, 'utf8') : null;
  }
  const log = git(dir, ['log', '--format=%B%x00', `${initialSha}..HEAD`]);
  const commitMessages = log.status === 0 ? log.stdout.split('\0').map((m) => m.trim()).filter(Boolean) : [];
  return { statusPorcelain: status, initialFiles, files, commitMessages };
}
