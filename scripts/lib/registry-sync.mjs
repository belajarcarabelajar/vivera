// scripts/lib/registry-sync.mjs
//
// The parts of the PR registry CLI that talk to git and GitHub. They live apart
// from scripts/pr-registry.mjs so the registry logic there stays pure and
// testable without a repository; everything here reads the outside world first
// and then records it through the same compare-and-swap save path.
//
//   reconcile [--dry-run] [--stale-days N] [--close-stale] [--no-cleanup]
//   claim ... --worktree
//   open <session> --title <t> --body-file <f> --review correct@<sha>|--self-review <reason> [--owner-waiver <words>] [--size-waiver <words>] [--no-request-check <reason>] [--draft]
//   open <session> --branch <head-branch> ... [--gate-waiver <reason>]   (an extra PR)

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { loadRegistry, mutateRegistry, setPr } from '../pr-registry.mjs';
import { addExtra, applyExtras, extraTarget, openExtras, readExtras } from './registry-extra.mjs';
import { maskUserinfo } from './sync-guards.mjs';
import { closeoutVerdict, resolveMergeRepo } from './closeout-verdict.mjs';
import { runCleanup } from './session-cleanup.mjs';
import { bodyWithReview, gateLine, gateRefusal, prCodeLines, reviewEvidence, sizeEvidence } from './registry-evidence.mjs';
import { requestCheck } from './registry-request-check.mjs';

const DAY_MS = 86400000;
const LIVE_STATES = ['isolated', 'active', 'verified', 'open'];

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', ...opts });
  const err = r.error ? r.error.message : (r.stderr || '').trim();
  return { ok: r.status === 0, out: (r.stdout || '').trim(), err };
}

// owner/repo from an origin URL: https://host/o/r(.git), ssh://git@host/o/r(.git)
// or the scp-like git@host:o/r(.git). Anything else is null, never a guess.
export function parseRemote(url) {
  const m = /^(?:https?:\/\/[^/]+\/|ssh:\/\/[^/]+\/|[^@\s/]+@[^:\s]+:)([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(String(url).trim());
  return m ? `${m[1]}/${m[2]}` : null;
}

const isWorkTree = (p) => existsSync(p) && run('git', ['-C', p, 'rev-parse', '--show-toplevel']).out === realpathSync(p);

// Which repository a session belongs to. Never a guess: a legacy session with no
// `repo` once fell back to this repository and matched an unrelated PR with the
// same number, which would have recorded it as merged.
export function resolveRepoPath(session, rootDir) {
  if (session.repo) return { path: session.repo };
  const parts = path.resolve(session.worktree).split(path.sep);
  for (let i = parts.length - 2; i > 0; i--) {
    if (!parts[i].endsWith('-wt')) continue;
    const sibling = [...parts.slice(0, i), parts[i].slice(0, -3)].join(path.sep);
    if (isWorkTree(sibling)) return { path: sibling };
    break;
  }
  // The main checkout, not a linked worktree of it, names the `-wt` directory.
  const common = run('git', ['-C', rootDir, 'rev-parse', '--path-format=absolute', '--git-common-dir']);
  const main = common.ok ? path.dirname(common.out) : rootDir;
  const wt = path.resolve(session.worktree);
  for (const dir of [`${main}-wt`, path.join(path.dirname(main), 'ai-skills-wt')]) {
    if (wt.startsWith(`${dir}${path.sep}`)) return { path: rootDir };
  }
  return { error: `no repo recorded and none derivable from worktree ${session.worktree}` };
}

function resolveSlug(repoPath, cache) {
  if (!cache.has(repoPath)) {
    const r = run('git', ['-C', repoPath, 'remote', 'get-url', 'origin']);
    const slug = r.ok ? parseRemote(r.out) : null;
    cache.set(repoPath, slug ? { slug } : { error: `cannot resolve owner/repo for ${repoPath}: ${r.ok ? `unrecognised origin ${maskUserinfo(r.out)}` : r.err}` });
  }
  return cache.get(repoPath);
}

function readPr(slug, pr) {
  const r = run('gh', ['pr', 'view', String(pr), '-R', slug, '--json', 'state,mergedAt,closedAt,headRefName']);
  if (!r.ok) return { error: `gh pr view ${pr} -R ${slug} failed: ${r.err}` };
  try {
    return { pr: JSON.parse(r.out) };
  } catch {
    return { error: `gh pr view ${pr} -R ${slug} printed no JSON: ${r.out}` };
  }
}

// Re-checked at write time: a session that finished, or (for a stale close)
// gained a PR, since the read keeps what it has now.
export function applyReconcile(registry, facts) {
  const apply = (s) => {
    const fact = facts.get(s.session);
    if (!fact || !LIVE_STATES.includes(s.state) || (fact.stale && (s.pr || s.extra_prs?.length))) return s;
    return { ...s, ...fact.patch };
  };
  return { ...registry, sessions: registry.sessions.map(apply) };
}

// Reads first, then writes once. The mutation only replays facts already read,
// so mutateRegistry can re-apply it on a conflict without calling GitHub again.
// `verdict` and `cleanup` are injected so tests can make them throw.
// Each session this run marks merged then goes through the same guarded worktree
// cleanup as `session-cleanup.mjs --session` (2026-12-04, owner: the user's "done"
// was the only trigger, and 65 of 76 recent worktree sessions never ran it). The
// guards keep a worktree with a live process, an uncommitted change or a unique
// gitignored file; --no-cleanup skips the step.
export function reconcile({ registryPath, rootDir, flags, verdict = closeoutVerdict, cleanup = runCleanup }) {
  const staleDays = flags['stale-days'] === undefined ? 7 : Number(flags['stale-days']);
  if (!Number.isFinite(staleDays) || staleDays < 0) throw new Error(`--stale-days must be a non-negative number, got ${flags['stale-days']}`);
  const dryRun = flags['dry-run'] === true;
  const closeStale = flags['close-stale'] === true;
  const noCleanup = flags['no-cleanup'] === true;
  const now = new Date();
  const { sessions } = loadRegistry(registryPath);
  const live = sessions.filter((s) => LIVE_STATES.includes(s.state));
  const facts = new Map();
  const counts = { merged: 0, closed: 0, stale: 0, skipped: 0 };
  const lines = [];
  const slugs = new Map();
  // Index of each merged line, so the session's close-out verdict prints under it,
  // with the repository this read resolved (a session without `repo` would
  // otherwise be measured in this repository).
  const mergedLine = new Map();
  const readRecorded = (s, number, branch) => {
    const where = resolveRepoPath(s, rootDir);
    const repo = where.error ? where : resolveSlug(where.path, slugs);
    const read = repo.error ? repo : readPr(repo.slug, number);
    if (!read.error && read.pr.headRefName !== branch) return { error: `branch mismatch: registry ${branch}, GitHub ${read.pr.headRefName}` };
    return { ...read, slug: repo.slug, path: where.path };
  };

  for (const s of live) {
    if (!s.pr) {
      const age = now - Date.parse(s.claimed_at ?? '');
      if (age > staleDays * DAY_MS && !s.extra_prs?.length) {
        counts.stale++;
        lines.push(`stale ${s.session} claimed ${s.claimed_at}, no PR${closeStale ? ' -> closed' : ' (pass --close-stale to close)'}`);
        if (closeStale) facts.set(s.session, { patch: { state: 'closed', closed_at: now.toISOString() }, stale: true });
      }
      continue;
    }
    const read = readRecorded(s, s.pr, s.branch);
    if (read.error) {
      counts.skipped++;
      lines.push(`skipped ${s.session} (PR #${s.pr}): ${read.error}`);
      continue;
    }
    const { state, mergedAt, closedAt } = read.pr;
    if (state === 'MERGED') {
      counts.merged++;
      mergedLine.set(lines.length, { ...s, repo: read.path });
      lines.push(`merged ${s.session} (PR #${s.pr} on ${read.slug}) at ${mergedAt}`);
      facts.set(s.session, { patch: { state: 'merged', merged_at: mergedAt } });
    } else if (state === 'CLOSED') {
      counts.closed++;
      lines.push(`closed ${s.session} (PR #${s.pr} on ${read.slug}) at ${closedAt}`);
      facts.set(s.session, { patch: { state: 'closed', closed_at: closedAt } });
    } else if (state !== 'OPEN') {
      counts.skipped++;
      lines.push(`skipped ${s.session} (PR #${s.pr}): unexpected GitHub state ${JSON.stringify(state)}`);
    }
  }

  // Lines only, never a mergedLine: an extra that merged says nothing about the
  // worktree, which the session may still be using.
  const extras = readExtras(sessions, readRecorded);
  lines.push(...extras.lines);
  counts.skipped += extras.skipped;

  // Counted from the write itself, because a stale close is dropped when the
  // session gained a PR since the read.
  let staleClosed = 0;
  if (facts.size + extras.facts.size > 0 && !dryRun) {
    mutateRegistry((registry) => {
      const next = applyReconcile(registry, facts);
      staleClosed = next.sessions.filter((s, i) => s !== registry.sessions[i] && facts.get(s.session)?.stale).length;
      return applyExtras(next, extras.facts);
    }, { registryPath });
  }
  lines.forEach((l, i) => {
    console.log(dryRun ? `[dry run] ${l}` : l);
    const s = mergedLine.get(i);
    if (s && !dryRun) for (const v of verdictLines(verdict, s)) console.log(v);
    if (s && !dryRun && !noCleanup) for (const c of cleanupLines(cleanup, s)) console.log(c);
  });
  if (dryRun) console.log('dry run: nothing written');
  console.log(`reconciled ${live.length}: merged ${counts.merged}, closed ${counts.closed}, stale ${counts.stale}, stale-closed ${staleClosed}, skipped ${counts.skipped}${extras.read ? `; extra PRs: read ${extras.read}, merged ${extras.merged}, closed ${extras.closed}` : ''}`);
  return counts.skipped > 0 ? 1 : 0;
}

// The merge is already recorded, so a cleanup that keeps the worktree or fails is
// reported, never fatal. A session whose worktree folder is gone needs nothing.
function cleanupLines(cleanup, session) {
  if (!session.worktree || !existsSync(session.worktree)) return [];
  try {
    return cleanup({ worktree: session.worktree, base: session.base ?? 'main' }).lines;
  } catch (e) {
    return [`note: worktree cleanup for ${session.session} not run: ${e.message}`];
  }
}

// The merge is already recorded, so a verdict that fails is reported, never fatal.
function verdictLines(verdict, session) {
  try {
    return verdict(session, { repoRoot: resolveMergeRepo(session) }).lines;
  } catch (e) {
    return [`note: close-out verdict for ${session.session} not checked: ${e.message}`];
  }
}

const real = (p) => (existsSync(p) ? realpathSync(p) : path.resolve(p));

// `git worktree list --porcelain` prints one block per worktree: a `worktree`
// line, then `HEAD`, then `branch refs/heads/<name>` unless detached.
function hasWorktree(repo, worktree, branch) {
  const r = run('git', ['-C', repo, 'worktree', 'list', '--porcelain']);
  if (!r.ok) return false;
  return r.out.split(/\n\s*\n/).some((block) => {
    const wt = /^worktree (.+)$/m.exec(block);
    return wt && real(wt[1]) === real(worktree) && block.split('\n').includes(`branch refs/heads/${branch}`);
  });
}

// Registry refs are validated at load; this also stops git reading one as an
// option. Left out of the printed command, which is what a person would type.
const EOO = '--end-of-options';

export function setupWorktree(session, repoRoot) {
  const repo = session.repo ?? path.resolve(repoRoot);
  if (existsSync(session.worktree) && hasWorktree(repo, session.worktree, session.branch)) {
    console.log(`${session.worktree} is already a worktree on ${session.branch}; skipping`);
    return 0;
  }
  // After a crash the folder can be gone while the branch survives; prune drops
  // the stale entry and the add then reuses the branch instead of `-b`.
  const branchExists = run('git', ['-C', repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${session.branch}`]).ok;
  // Under VIVERA_WORKTREE_ROOT (the external disk) the worktree comes from
  // `wt-new`, which refuses an unmounted disk, links node_modules from the main
  // checkout, and locks the worktree so a prune while the disk is away keeps it.
  const root = process.env.VIVERA_WORKTREE_ROOT;
  const external = Boolean(root) && session.worktree.startsWith(`${path.resolve(root)}${path.sep}`);
  const add = external
    ? ['wt-new', session.branch, path.basename(session.worktree), ...(branchExists ? [] : ['--from', `origin/${session.base}`])]
    : ['git', 'worktree', 'add', session.worktree, ...(branchExists ? [EOO, session.branch] : ['-b', session.branch, EOO, `origin/${session.base}`])];
  for (const [cmd, ...args] of [['git', 'worktree', 'prune'], ['git', 'fetch', EOO, 'origin', session.base], add]) {
    const r = cmd === 'git' ? run(cmd, ['-C', repo, ...args]) : run(cmd, args, { cwd: repo });
    console.log(`${r.ok ? 'ok' : 'FAILED'}: ${cmd} ${args.filter((a) => a !== EOO).join(' ')} (in ${repo})`);
    if (!r.ok) {
      console.error(r.err);
      return 1;
    }
    for (const out of [r.out, r.err]) if (out) console.log(`  ${out.replace(/\n/g, '\n  ')}`);
  }
  return 0;
}

// What a claim without --worktree leaves to the session.
export function printNextSteps(session) {
  console.log('');
  console.log('Next, in the repository, before any subagent writes:');
  console.log(`  git worktree prune`);
  console.log(`  git fetch origin ${session.base}`);
  console.log(process.env.VIVERA_WORKTREE_ROOT
    ? `  wt-new ${session.branch} ${path.basename(session.worktree)} --from origin/${session.base}`
    : '  no VIVERA_WORKTREE_ROOT: set it, then claim again with --worktree (wt-new)');
  console.log('Gates that need gitignored local state (plans, configs, node_modules): symlink it into a detached /tmp worktree at the session head, never into this worktree (MEMORY.md L56).');
}

export function openPr({ registryPath, rootDir, positional, flags }) {
  const [id] = positional;
  if (!id || !flags.title || !flags['body-file']) throw new Error('open needs <session> --title <t> --body-file <f> [--draft]');
  // gh runs inside the session repository, so a relative path must be fixed
  // against the caller's directory first.
  const bodyFile = path.resolve(process.cwd(), flags['body-file']);
  if (!existsSync(bodyFile)) {
    console.error(`❌ --body-file ${bodyFile} does not exist`);
    return 2;
  }
  const { sessions } = loadRegistry(registryPath);
  const slot = sessions.find((x) => x.session === id);
  if (!slot) throw new Error(`no slot for session "${id}"; claim it first`);
  // Every step below reads the branch and the waiver from `s`, so an extra PR goes
  // through the same checks as the main one, under its own branch.
  const extra = flags.branch !== undefined;
  const s = extra ? extraTarget(sessions, slot, { branch: flags.branch, waiver: flags['gate-waiver'] }) : slot;
  const openAs = extra ? openExtras(s).find((e) => e.branch === s.branch)?.number : s.state === 'open' && s.pr;
  if (openAs) {
    console.log(`${s.session} is already open as PR #${openAs}${extra ? ` from ${s.branch}` : ''}; nothing to do`);
    return 0;
  }
  if (!extra && s.state !== 'verified') {
    throw new Error(`session "${s.session}" is ${s.state}; open needs a verified session, so run the local checks and the diff audit first`);
  }
  const cwd = s.repo ?? rootDir;
  // `--branch HEAD` or a tag would pass the gate, which skips a branch that does not
  // exist, and then be pushed.
  if (extra && !run('git', ['-C', cwd, 'rev-parse', '--verify', '--quiet', `refs/heads/${s.branch}`]).ok) {
    throw new Error(`branch ${s.branch} does not exist in ${cwd}`);
  }
  // Asked again here: a commit made after `verified` (a review fix) has no receipt yet.
  const refused = gateRefusal(s, {
    repo: cwd,
    waiver: s.gate_waiver,
    ...(extra && { waive: `open ${s.session} --branch ${s.branch} ... --gate-waiver "<reason>" (written in the PR body)` }),
  });
  if (refused) {
    console.error(`❌ ${refused.join('\n')}`);
    return 1;
  }
  const evidence = reviewEvidence({ review: flags.review, selfReview: flags['self-review'], ownerWaiver: flags['owner-waiver'], cwd, branch: s.branch, base: `origin/${s.base}` });
  if (evidence.error) {
    console.error(`❌ ${evidence.error}`);
    return 2;
  }
  const request = requestCheck(readFileSync(bodyFile, 'utf8'), flags['no-request-check']);
  if (request.error) {
    console.error(`❌ ${request.error}`);
    return 2;
  }
  const size = sizeEvidence({ lines: prCodeLines(cwd, `origin/${s.base}`, s.branch), waiver: flags['size-waiver'], base: `origin/${s.base}` });
  if (size.error) {
    console.error(`❌ ${size.error}`);
    return 2;
  }
  const push = run('git', ['-C', cwd, 'push', '-u', EOO, 'origin', s.branch]);
  console.log(`${push.ok ? 'ok' : 'FAILED'}: git push -u origin ${s.branch} (in ${cwd})`);
  if (!push.ok) {
    console.error(push.err);
    return 1;
  }
  const args = ['pr', 'create', '--base', s.base, '--head', s.branch, '--title', flags.title, '--body-file', bodyWithReview(bodyFile, [evidence.line, size.line, request.line, gateLine(s, cwd)].filter(Boolean))];
  if (flags.draft === true) args.push('--draft');
  const r = run('gh', args, { cwd });
  if (!r.ok) {
    console.error(r.err);
    return 1;
  }
  const m = /\/pull\/(\d+)/.exec(r.out);
  if (!m) throw new Error(`gh pr create printed no PR URL: ${r.out}`);
  const number = Number(m[1]);
  const at = new Date().toISOString();
  let result;
  try {
    ({ result } = mutateRegistry((registry) => (extra
      ? addExtra(registry, s.session, { number, branch: s.branch, at })
      : setPr(registry, s.session, number, at)), { registryPath }));
  } catch (e) {
    // The PR exists on GitHub now, so the only safe recovery is recording it.
    console.log(r.out);
    console.error(`error: PR #${m[1]} was created but not recorded: ${e.message}`);
    console.error(`Record it once the registry loads: bun scripts/pr-registry.mjs pr ${s.session} --number ${m[1]}${extra ? ` --extra --branch ${s.branch}` : ''}`);
    return 1;
  }
  console.log(r.out);
  console.log(`✅ recorded ${extra ? 'extra ' : ''}PR #${number} for ${result.session.session} (${result.session.state})`);
  return 0;
}
