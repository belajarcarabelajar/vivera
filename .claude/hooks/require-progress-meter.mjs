#!/usr/bin/env bun
// .claude/hooks/require-progress-meter.mjs
//
// Stop hook that the vivera skill registers in its frontmatter: while the session works from a plan
// checklist, a turn-end message opens with the progress meter ("Progress Meter at Checkpoints" in
// vivera-rules reference 06). Rule text alone did not hold: 7 sessions without a trigger snippet that
// loaded the skill and wrote a plan checklist printed 0 meter lines in about 500 assistant messages
// (transcript scan, 2026-11-27); the rule then sat only in reference 06, which no status message loads.
//
// The plan is the last `docs/code-plan/plans/<name>.md` path in the transcript that exists on disk
// (absolute, or relative to the session cwd), counting only a plan the session works from: one it
// wrote (an edit tool, plan-mark-done, ultra-plan-runner, `sed -i`, a redirect: planWrites) or one the
// user named in their own message. Reading a plan is not working from it: an issue audit that read two
// dozen plans was asked for the 0/61 bar of one of them once its own two plans closed (2026-12-18).
// Tool output and Stop hook feedback are skipped too, because a `ps` line during a due-list run once
// made a session whose plan was Complete look like it worked from an open Snipset plan (2026-12-03),
// and the feedback then repeated that path. Text that is not JSONL (the OpenCode plugin, which filters
// with the same planWrites) is read whole. Its steps are counted the way plan-status.mjs counts
// them: boxes inside `### Task` sections, outside code fences. The message passes when its first
// non-empty line is a debt-sweep star line or a bar whose N/M, percent and filled segments match the
// file. A block is {"decision":"block"} on stdout, so Claude rewrites the message once; a rewrite is
// never blocked again (stop_hook_active), and every failure exits 0 with no output, because a crashing
// Stop hook must not trap the session.
//
// One plan name, one copy: the latest mentioned copy that is on disk, so an older worktree copy never
// outranks a later closeout copy. A name with no copy on disk (its worktrees removed) is read from
// `origin/main` of the session cwd, at most GIT_READS names per turn. A plan whose status is Complete,
// Abandoned or Superseded asks for no meter, but a bar printed for it must still match: the
// 2026-12-03 Snipset session copied a 0/24 bar into five messages after the plan closed at 24/24 and
// both copies were removed, and with no file the hook let every bar through.
//
// Does not catch: a plan path the transcript only spells through a variable (`${dir}/docs/...`), so
// no existing file matches; a removed plan whose repo is not the session cwd, or whose ticks are not on
// origin/main yet (the ref is as fresh as the last fetch); a resumed plan the user did not name by path,
// until the session's first write to it; a write through another command (`cp`, `perl -pi`). Over-catches:
// a plain answer in a session that has an open plan is asked for the meter too (one bounce at most), and
// a later write to another open plan takes over. `+1 item` may follow N/M or the item.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

const PLAN_DIR = "docs/code-plan/plans/";
const PLAN_NAME = /[\w.-]+\.md/y;
const PATH_CHAR = /[\w.@+~\/-]/;
const STEP = /^\s*[-*] \[([ xX])\]\s*(.*)$/;
const TASK = /^###\s+(Task\b.*)$/;
const FENCE = /^\s*(\`\`\`|~~~)/;
const BAR = /^`?([▰▱]{10})`?\s+(\d{1,3})%\s*·\s*(\d+)\/(\d+)\s*(?:\(?\+\d+ items?\)?\s*)?·\s*\S/;
const STARS = /^\`?[★☆]+(?:\`|\s|$)/;
const CLOSED = /^\s*status:\s*(Complete|Abandoned|Superseded)\s*$/im;
const GIT_READS = 3;
const EDIT_TOOL = /^(?:edit|multiedit|write|notebookedit|patch|apply_patch)$/i;
// A one-line value that is a plan path, or a patch header naming one.
const PLAN_TARGET = /^(?:\*\*\* (?:Add|Update) File: )?(?:[~./\w-][^\n]*\/)?docs\/code-plan\/plans\/[\w.-]+\.md$/;
// A command that writes the plan it names: the two plan scripts, an in-place edit, or a redirect into it.
const PLAN_WRITER = /\bbun\s+(?:run\s+)?\S*(?:plan-mark-done|ultra-plan-runner)\.mjs\b|\bsed\s+(?:-\S+\s+)*(?:-\w*i|--in-place)|\b(?:sd|tee)\s|>\s*["']?(?=[^\s"'|&;]*docs\/code-plan\/plans\/)/;

// Steps of the plan: boxes inside a Task section (which ends at the next level 2 or 3 heading),
// outside code fences. `current` is the first Task section with an open box.
export function countSteps(md) {
  let done = 0;
  let total = 0;
  let current = null;
  let fenced = false;
  let task = null;
  for (const line of String(md).split(/\r?\n/)) {
    if (FENCE.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const t = TASK.exec(line);
    if (t) {
      task = t[1].trim();
      continue;
    }
    if (/^#{2,3}\s/.test(line)) task = null;
    const s = STEP.exec(line);
    if (!s || task === null) continue;
    total++;
    if (s[1] !== " ") done++;
    else current ??= task;
  }
  return { done, total, current };
}

export function meterLine({ done, total, current }) {
  const filled = Math.floor((done * 10) / total);
  const pct = Math.floor((done * 100) / total);
  return `${"▰".repeat(filled)}${"▱".repeat(10 - filled)} ${pct}% · ${done}/${total} · ${current ?? "done"}`;
}

// Every string inside a value, one per line, leaving out keys in skip. Tool inputs are read this way,
// not through JSON.stringify, which writes a newline as `\n` and so glues an `n` to a plan path that
// starts a line of a multi-line command.
export function leafText(value, skip = new Set()) {
  const out = [];
  const walk = (v) => {
    if (typeof v === "string") out.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) if (!skip.has(k)) walk(x);
  };
  walk(value);
  return out.join("\n");
}

// The part of a tool call that writes a plan, or "": the target of an edit tool (never the text it
// writes, which may only cite a plan), and each command of a shell script that writes the plan it names.
export function planWrites(name, input) {
  const text = leafText(input);
  if (!text.includes(PLAN_DIR)) return "";
  if (EDIT_TOOL.test(name ?? "")) return text.split("\n").filter((l) => PLAN_TARGET.test(l.trim())).join("\n");
  return text.replace(/\\\r?\n/g, " ").split(/\r?\n|;|&&|\|\|| \| /).filter((c) => c.includes(PLAN_DIR) && PLAN_WRITER.test(c)).join("\n");
}

// The transcript text that says which plan the session works from: the plan writes of its tool calls,
// user messages other than tool results, Stop hook feedback, injected messages and compaction summaries,
// and messages the user typed while a turn ran (queued task notifications, agent relays and reminders
// are not the user's). Text that is not Claude Code JSONL is returned as it is.
export function ownText(transcript) {
  const lines = String(transcript).split(/\r?\n/);
  const first = lines.find((l) => l.trim() !== "");
  let probe = null;
  try {
    probe = JSON.parse(first ?? "");
  } catch {}
  if (!probe || typeof probe !== "object" || Array.isArray(probe) || !("type" in probe)) return String(transcript);
  const out = [];
  const keep = (t) => {
    if (typeof t === "string" && !t.startsWith("Stop hook feedback:")) out.push(t);
  };
  for (const line of lines) {
    if (!line.includes(PLAN_DIR)) continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    const queued = rec?.type === "attachment" && rec.attachment?.type === "queued_command" ? rec.attachment : null;
    if (queued) {
      const p = queued.prompt;
      const prompt = Array.isArray(p) ? p.filter((b) => b?.type === "text").map((b) => b.text).join("\n") : String(p ?? "");
      const meta = rec.isMeta || queued.isMeta || queued.reminderId || queued.commandMode === "task-notification" || prompt.startsWith("<task-notification>");
      if (queued.humanTurn === true || !meta) keep(prompt);
      continue;
    }
    if (rec?.type !== "assistant" && rec?.type !== "user") continue;
    if (rec.isCompactSummary || (rec.isMeta && rec.humanTurn !== true)) continue;
    const content = rec.message?.content;
    if (typeof content === "string") {
      if (rec.type === "user") keep(content);
      continue;
    }
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (block?.type === "text" && rec.type === "user") keep(block.text);
      else if (block?.type === "tool_use" && rec.type === "assistant") out.push(planWrites(block.name, block.input));
    }
  }
  return out.join("\n");
}

// Every `docs/code-plan/plans/<name>.md` mention, last first. A literal search plus a bounded walk
// left over path characters keeps this linear: a regex with a repeated directory group backtracks
// quadratically on base64-shaped output (14.7 s on 200 KB, review round 1).
function* planMentions(transcript) {
  let at = transcript.lastIndexOf(PLAN_DIR);
  while (at !== -1) {
    PLAN_NAME.lastIndex = at + PLAN_DIR.length;
    const name = PLAN_NAME.exec(transcript);
    if (name) {
      let start = at;
      while (start > 0 && at - start < 400 && PATH_CHAR.test(transcript[start - 1])) start--;
      yield transcript.slice(start, at) + PLAN_DIR + name[0];
    }
    at = at === 0 ? -1 : transcript.lastIndexOf(PLAN_DIR, at - 1);
  }
}

// The plan on origin/main of the session cwd, or null (no repo, no ref, no such file).
function originCopy(cwd, name) {
  if (!cwd) return null;
  const r = spawnSync("git", ["-C", cwd, "show", `origin/main:${PLAN_DIR}${name}`], { encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "ignore"] });
  return r.status === 0 ? r.stdout : null;
}

// Plan names in mention order, last first, each with its latest mentioned copy on disk (or null).
function planNames(transcript, cwd) {
  const names = new Map();
  for (const raw of planMentions(transcript)) {
    const name = raw.slice(raw.lastIndexOf("/") + 1);
    if (names.get(name)) continue;
    const p = raw.startsWith("~/") ? join(homedir(), raw.slice(2)) : isAbsolute(raw) ? raw : join(cwd ?? ".", raw);
    names.set(name, existsSync(p) ? p : null);
  }
  return names;
}

// open: the last mentioned plan that is still open. A closed plan mentioned later (a git log, an ls)
// is skipped, so it neither ends enforcement nor replaces the plan in progress. latest: the last
// mentioned plan with any status, which a printed bar is checked against when no plan is open.
function resolvePlans(transcript, cwd) {
  let latest = null;
  let reads = 0;
  for (const [name, p] of planNames(transcript, cwd)) {
    let found = null;
    if (p) found = { path: p, md: readFileSync(p, "utf8") };
    else if (reads < GIT_READS) {
      reads++;
      const md = originCopy(cwd, name);
      if (md !== null) found = { path: `origin/main:${PLAN_DIR}${name} (in ${cwd})`, md };
    }
    if (!found) continue;
    found.status = CLOSED.exec(found.md.slice(0, 2000))?.[1] ?? null;
    latest ??= found;
    if (!found.status) return { open: found, latest };
  }
  return { open: null, latest };
}

function meterMatches(first, steps) {
  if (STARS.test(first)) return true;
  const m = BAR.exec(first);
  if (!m) return false;
  const [, bar, pct, n, total] = m;
  const expected = meterLine(steps);
  return Number(n) === steps.done && Number(total) === steps.total && expected.startsWith(`${bar} ${pct}% · `);
}

export function checkMeter(input) {
  if (!input || input.stop_hook_active || !input.transcript_path) return null;
  // No message field means a harness that does not send it: fail open, like require-exit-code.
  if (input.last_assistant_message == null) return null;
  if (!existsSync(input.transcript_path)) return null;
  return meterReason({ transcript: readFileSync(input.transcript_path, "utf8"), cwd: input.cwd, message: input.last_assistant_message });
}

// The check on transcript text, for a harness with no transcript file (the OpenCode plugin passes
// its session context as JSON).
// raw: the caller already kept only the session's own text (the OpenCode plugin).
export function meterReason({ transcript, cwd, message, raw = false }) {
  const { open, latest } = resolvePlans(raw ? String(transcript ?? "") : ownText(transcript ?? ""), cwd);
  // A plan with no task steps has no meter. A bar passes when it matches the open plan or the last
  // mentioned one (a stale checkout can hold an old open plan the session only listed).
  const plans = [...new Set([open, latest])].filter((p) => p && (p.steps = countSteps(p.md)).total > 0);
  if (plans.length === 0) return null;
  const first = String(message ?? "").split(/\r?\n/).find((l) => l.trim() !== "")?.trim() ?? "";
  if (plans.some((p) => meterMatches(first, p.steps))) return null;
  const found = plans[0];
  const plan = found.path;
  const steps = found.steps;
  if (found.status) {
    if (!BAR.test(first)) return null;
    return [
      `The plan ${plan} is ${found.status} (${steps.done} of ${steps.total} task steps checked), so the meter on your first line is out of date.`,
      "Rewrite your message so its first line is either the meter computed from that file:\n",
      `${meterLine(steps)}\n`,
      "or no meter at all. Never copy a meter from an earlier message; count it from the plan. Keep the rest",
      "of the message as it was and start no new work.",
    ].join(" ").replace(/ ?\n ?/g, "\n");
  }
  return [
    `This session works from the plan ${plan} (${steps.done} of ${steps.total} task steps checked).`,
    "Rewrite your message so its first line is the progress meter computed from that file:\n",
    `${meterLine(steps)}\n`,
    "During the debt sweep use one star per debt instead (★ closed, ☆ open). Keep the rest of the",
    "message as it was and start no new work. The meter stays in chat; never write it into a file.",
  ].join(" ").replace(/ ?\n ?/g, "\n");
}

if (import.meta.main) {
  try {
    const reason = checkMeter(JSON.parse(await Bun.stdin.text()));
    if (reason) process.stdout.write(JSON.stringify({ decision: "block", reason }));
  } catch {
    // Unparseable input or an unreadable file lets the stop through.
  }
  process.exit(0);
}
