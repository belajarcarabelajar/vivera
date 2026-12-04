// scripts/require-progress-meter.test.mjs
//
// The Stop hook that sends a turn-end message back when a plan checklist exists and the
// message does not open with the progress meter. Unit cases go through check() with a real
// transcript and plan on disk; the spawn cases feed the hook JSON on stdin the way Claude Code does.
import { afterAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkMeter as check, countSteps, meterReason } from "../.claude/hooks/require-progress-meter.mjs";
import { parse } from "yaml";
import { planStatus } from "./plan-status.mjs";

const ROOT = path.join(import.meta.dir, "..");
const HOOK = path.join(ROOT, ".claude", "hooks", "require-progress-meter.mjs");
const MASTER = path.join(ROOT, "VIVERA.md");

// Two of five task steps checked; a fenced example and a non-task box must not count.
const PLAN = [
  "---",
  "schema: ultra-plan/v1",
  "plan_id: 2026-11-27-demo",
  "status: Approved",
  "---",
  "# Demo",
  "- [ ] not a step: outside any Task section",
  "```",
  "- [ ] fenced example",
  "```",
  "### Task T1: Hook",
  "- [x] Step 1 (RED)",
  "- [x] Step 2 (GREEN)",
  "### Task T2: Rule text",
  "- [ ] Step 1: edit",
  "- [ ] Step 2: validate",
  "### Task T3: Pull request",
  "- [ ] Step 1: open",
  "## Approval",
  "- [ ] Merge",
  "",
].join("\n");

// Every scratch directory this file makes, removed when the file ends (they piled up by the hundred
// in ~/.cache/tmp before, one per test per run).
const made = [];
const scratch = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "require-progress-meter-"));
  made.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

// A transcript line in Claude Code's JSONL shape: an assistant tool_use that touched a path.
const touch = (p) => JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Read", input: { file_path: p } }] } });

function session({ plan = PLAN, planName = "2026-11-27-demo.md", lines } = {}) {
  const dir = scratch();
  const plans = path.join(dir, "docs", "code-plan", "plans");
  fs.mkdirSync(plans, { recursive: true });
  const planPath = path.join(plans, planName);
  if (plan !== null) fs.writeFileSync(planPath, plan);
  const transcript = path.join(dir, "transcript.jsonl");
  fs.writeFileSync(transcript, (lines ?? [touch(planPath)]).join("\n") + "\n");
  return { dir, planPath, transcript };
}

const input = (s, message, extra = {}) => ({ hook_event_name: "Stop", cwd: s.dir, transcript_path: s.transcript, last_assistant_message: message, ...extra });

const BAR = "▰▰▰▰▱▱▱▱▱▱ 40% · 2/5 · Task T2: Rule text";

describe("countSteps", () => {
  test("counts only boxes inside Task sections, outside code fences", () => {
    expect(countSteps(PLAN)).toEqual({ done: 2, total: 5, current: "Task T2: Rule text" });
  });

  test("agrees with plan-status on the fixture and on every plan in this checkout", () => {
    const dir = path.join(ROOT, "docs", "code-plan", "plans");
    const real = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".md")).map((f) => fs.readFileSync(path.join(dir, f), "utf8")) : [];
    for (const md of [PLAN, ...real]) {
      const { done, total } = countSteps(md);
      expect({ done, total }).toEqual(planStatus(md).task_steps);
    }
  });
});

describe("check", () => {
  test("blocks a message without a meter and hands back the computed bar", () => {
    const s = session();
    const reason = check(input(s, "T1 is done; moving on to the rule text."));
    expect(reason).toContain("▰▰▰▰▱▱▱▱▱▱ 40% · 2/5 · Task T2: Rule text");
    expect(reason).toContain(s.planPath);
  });

  test("blocks a bar whose N/M differs from the plan file", () => {
    const s = session();
    expect(check(input(s, "▰▰▰▰▰▰▱▱▱▱ 60% · 3/5 · Task T2\n\nUpdate."))).toContain("2/5");
  });

  test("blocks a bar whose segments or percent disagree with its own N/M", () => {
    const s = session();
    expect(check(input(s, "▰▰▰▰▰▱▱▱▱▱ 50% · 2/5 · Task T2"))).not.toBeNull();
  });

  test("allows a correct bar on the first non-empty line", () => {
    const s = session();
    expect(check(input(s, `\n${BAR}\n\nT1 done.`))).toBeNull();
    expect(check(input(s, `${BAR} (+1 item)\n\nFound one more step.`))).toBeNull();
  });

  test("allows a debt-sweep star line", () => {
    const s = session();
    expect(check(input(s, "★★★☆☆\n\nThree of five debts closed."))).toBeNull();
  });

  test("allows the rewrite a block already asked for, so it never loops", () => {
    const s = session();
    expect(check(input(s, "No meter here.", { stop_hook_active: true }))).toBeNull();
  });

  test("allows a session that never touched a plan", () => {
    const s = session({ lines: [JSON.stringify({ type: "user", message: { content: "hello" } })] });
    expect(check(input(s, "Plain answer."))).toBeNull();
  });

  test("allows when the plan file is gone, has no steps, or is Complete", () => {
    expect(check(input(session({ plan: null }), "Plain answer."))).toBeNull();
    expect(check(input(session({ plan: "# Empty\n- [ ] loose box\n" }), "Plain answer."))).toBeNull();
    expect(check(input(session({ plan: PLAN.replace("status: Approved", "status: Complete") }), "Plain answer."))).toBeNull();
  });

  test("allows input without a transcript or a message", () => {
    expect(check({})).toBeNull();
    expect(check(null)).toBeNull();
    expect(check({ transcript_path: "/nonexistent/transcript.jsonl", last_assistant_message: "x" })).toBeNull();
  });

  test("uses the last plan the session touched, resolving a relative path against cwd", () => {
    const s = session();
    const other = path.join(s.dir, "docs", "code-plan", "plans", "2026-11-28-other.md");
    fs.writeFileSync(other, PLAN.replace("- [ ] Step 1: edit", "- [x] Step 1: edit"));
    fs.writeFileSync(s.transcript, [touch(s.planPath), touch("docs/code-plan/plans/2026-11-28-other.md")].join("\n") + "\n");
    expect(check(input(s, "Update."))).toContain("3/5");
  });

  test("skips a later path that does not exist and falls back to an earlier one", () => {
    const s = session();
    fs.writeFileSync(s.transcript, [touch(s.planPath), touch("/nowhere/docs/code-plan/plans/2026-01-01-gone.md")].join("\n") + "\n");
    expect(check(input(s, "Update."))).toContain("2/5");
  });
});

describe("meterReason", () => {
  test("checks transcript text directly, with no transcript file", () => {
    const s = session();
    const transcript = JSON.stringify([{ type: "tool", input: { filePath: "docs/code-plan/plans/2026-11-27-demo.md" } }]);
    expect(meterReason({ transcript, cwd: s.dir, message: "Update." })).toContain(BAR);
    expect(meterReason({ transcript, cwd: s.dir, message: BAR })).toBeNull();
    expect(meterReason({ transcript: "no plan here", cwd: s.dir, message: "Update." })).toBeNull();
  });
});

describe("review round 1", () => {
  test("a long run of path-like characters does not stall the scan", () => {
    const s = session();
    // Base64-shaped output: a long run of path characters with no slash, the shape the reviewer timed
    // at 3.7 s for 100 KB under the first regex.
    const blob = "aB3+xY9_".repeat(25000);
    fs.writeFileSync(s.transcript, [touch(s.planPath), JSON.stringify({ type: "user", message: { content: blob } })].join("\n") + "\n");
    const t0 = performance.now();
    expect(check(input(s, "Update."))).toContain("2/5");
    expect(performance.now() - t0).toBeLessThan(500);
  });

  test("a later mention of a closed plan falls back to the open one before it", () => {
    const s = session();
    const closed = path.join(s.dir, "docs", "code-plan", "plans", "2026-10-01-old.md");
    fs.writeFileSync(closed, PLAN.replace("status: Approved", "status: Complete"));
    fs.writeFileSync(s.transcript, [touch(s.planPath), touch(closed)].join("\n") + "\n");
    expect(check(input(s, "Update."))).toContain("2/5");
  });

  test("accepts +1 item right after N/M as well as after the item", () => {
    const s = session();
    expect(check(input(s, "▰▰▰▰▱▱▱▱▱▱ 40% · 2/5 (+1 item) · Task T2"))).toBeNull();
    expect(check(input(s, "▰▰▰▰▱▱▱▱▱▱ 40% · 2/5 +1 item · Task T2"))).toBeNull();
  });

  test("lets the stop through when the harness sends no message field", () => {
    const s = session();
    const { last_assistant_message, ...rest } = input(s, "x");
    expect(check(rest)).toBeNull();
  });
});

// The 2026-12-03 Snipset session: the plan was ticked and closed on main in a closeout worktree, both
// worktree copies were removed, and the session kept printing the 0/24 bar it had copied from earlier
// messages. With no copy on disk the hook saw no plan and let every bar through.
describe("stale bars", () => {
  const COMPLETE = PLAN.replace("status: Approved", "status: Complete").replaceAll("- [ ] Step", "- [x] Step");
  const DONE_BAR = "▰▰▰▰▰▰▰▰▰▰ 100% · 5/5 · done";
  const STALE_BAR = "▰▰▰▰▱▱▱▱▱▱ 40% · 2/5 · Task T2: Rule text";
  const git = (dir, ...args) => {
    const r = Bun.spawnSync(["git", "-C", dir, ...args], { env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
    if (r.exitCode !== 0) throw new Error(r.stderr.toString());
  };
  // A checkout whose origin/main holds the plan, the file itself gone from disk, and a transcript that
  // only names a removed worktree copy.
  function removedCopies(md) {
    const s = session({ plan: md, lines: [touch("/nowhere/wt/repo-wt/closeout/docs/code-plan/plans/2026-11-27-demo.md")] });
    git(s.dir, "init", "-q");
    git(s.dir, "add", "docs");
    git(s.dir, "commit", "-q", "-m", "plan");
    git(s.dir, "update-ref", "refs/remotes/origin/main", "HEAD");
    fs.rmSync(s.planPath);
    return s;
  }

  test("a bar copied after every copy is gone is checked against origin/main", () => {
    const s = removedCopies(COMPLETE);
    const reason = check(input(s, `${STALE_BAR}\n\nUpdate.`));
    expect(reason).toContain("5/5");
    expect(reason).toContain("origin/main");
    expect(check(input(s, `${DONE_BAR}\n\nDone.`))).toBeNull();
    expect(check(input(s, "Plain answer."))).toBeNull();
  });

  test("an open plan found only on origin/main still asks for the meter", () => {
    const s = removedCopies(PLAN);
    expect(check(input(s, "Update."))).toContain(BAR);
    expect(check(input(s, BAR))).toBeNull();
  });

  test("a bar on a Complete plan on disk must match it; no bar is still fine", () => {
    const s = session({ plan: COMPLETE });
    expect(check(input(s, STALE_BAR))).toContain("5/5");
    expect(check(input(s, DONE_BAR))).toBeNull();
    expect(check(input(s, "Plain answer."))).toBeNull();
  });

  test("an earlier open copy of the same plan does not outrank a later Complete copy", () => {
    const s = session();
    const closeout = path.join(scratch(), "docs", "code-plan", "plans");
    fs.mkdirSync(closeout, { recursive: true });
    fs.writeFileSync(path.join(closeout, "2026-11-27-demo.md"), COMPLETE);
    fs.writeFileSync(s.transcript, [touch(s.planPath), touch(path.join(closeout, "2026-11-27-demo.md"))].join("\n") + "\n");
    expect(check(input(s, "Plain answer."))).toBeNull();
    expect(check(input(s, STALE_BAR))).toContain("5/5");
  });

  test("an old open plan with no task steps does not hide a stale bar for the closed plan", () => {
    const s = removedCopies(COMPLETE);
    const old = path.join(s.dir, "docs", "code-plan", "plans", "2026-10-01-old.md");
    fs.writeFileSync(old, "---\nstatus: Approved\n---\n# Old\n");
    fs.writeFileSync(s.transcript, [touch("docs/code-plan/plans/2026-10-01-old.md"), touch("/nowhere/wt/docs/code-plan/plans/2026-11-27-demo.md")].join("\n") + "\n");
    expect(check(input(s, STALE_BAR))).toContain("5/5");
    expect(check(input(s, DONE_BAR))).toBeNull();
  });

  test("a later mention of a copy that is gone does not replace a copy still on disk", () => {
    const s = session();
    fs.writeFileSync(s.transcript, [touch(s.planPath), touch("/nowhere/main/docs/code-plan/plans/2026-11-27-demo.md")].join("\n") + "\n");
    expect(check(input(s, "Update."))).toContain(BAR);
  });
});

function spawn(stdin) {
  const r = Bun.spawnSync(["bun", HOOK], { stdin: Buffer.from(stdin) });
  return { code: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() };
}

describe("hook process", () => {
  test("prints a block decision with the reason", () => {
    const s = session();
    const r = spawn(JSON.stringify(input(s, "Update without a meter.")));
    expect(r.code).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.decision).toBe("block");
    expect(out.reason).toContain("2/5");
  });

  test("prints nothing when the message opens with the right bar", () => {
    const s = session();
    expect(spawn(JSON.stringify(input(s, BAR)))).toEqual({ code: 0, stdout: "", stderr: "" });
  });

  test("lets the stop through on input it cannot parse", () => {
    const r = spawn("not json");
    expect(r.code).toBe(0);
    expect(r.stdout).toBe("");
  });
});

describe("orchestrator frontmatter", () => {
  const text = fs.readFileSync(MASTER, "utf8");
  const fm = parse(text.slice(4, text.indexOf("\n---", 3)));
  const stop = fm.hooks?.Stop?.[0]?.hooks ?? [];
  const entry = stop.find((h) => h.command?.includes("require-progress-meter.mjs"));
  const command = entry?.command;

  test("registers the hook on Stop after require-exit-code", () => {
    expect(entry?.type).toBe("command");
    expect(stop[0].command).toContain("require-exit-code.mjs");
  });

  const install = (skillsDir) => {
    const dir = path.join(skillsDir, "vivera");
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(HOOK, path.join(dir, "require-progress-meter.mjs"));
  };
  const run = (stdin, env) => {
    const r = Bun.spawnSync(["sh", "-c", command], { stdin: Buffer.from(stdin), env: { PATH: process.env.PATH, ...env } });
    return { code: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() };
  };

  test("finds the script in the project's skills directory", () => {
    const s = session();
    const project = scratch();
    install(path.join(project, ".claude", "skills"));
    const r = run(JSON.stringify(input(s, "Update without a meter.")), { HOME: scratch(), CLAUDE_PROJECT_DIR: project });
    expect(JSON.parse(r.stdout).decision).toBe("block");
  });

  test("finds the script in the user's skills directory", () => {
    const s = session();
    const home = scratch();
    install(path.join(home, ".claude", "skills"));
    const r = run(JSON.stringify(input(s, "Update without a meter.")), { HOME: home, CLAUDE_PROJECT_DIR: scratch() });
    expect(JSON.parse(r.stdout).decision).toBe("block");
  });

  test("lets the stop through when the script is not installed", () => {
    const s = session();
    const r = run(JSON.stringify(input(s, "Update without a meter.")), { HOME: scratch(), CLAUDE_PROJECT_DIR: scratch() });
    expect(r).toEqual({ code: 0, stdout: "", stderr: "" });
  });
});

// Where a plan mention counts: the agent's own text and tool inputs, and the user's own messages.
// Tool output (a `ps` line, an `ls`, a due list) and the hook's own feedback name plans the
// session never worked from (2026-12-03: a `ps` line during a due-list run made a Complete-plan
// session look like it worked from an open Snipset plan, and the feedback repeated the path).
describe("plan source", () => {
  const result = (text) => JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: text }] } });
  const said = (text) => JSON.stringify({ type: "user", message: { role: "user", content: text } });

  test("a plan named only in tool output asks for no meter", () => {
    const s = session();
    fs.writeFileSync(s.transcript, result(`4102337 bun plan-closeout.mjs --readiness ${s.planPath}`) + "\n");
    expect(check(input(s, "Vivera is ready."))).toBeNull();
  });

  test("a plan named only in Stop hook feedback asks for no meter", () => {
    const s = session();
    fs.writeFileSync(s.transcript, said(`Stop hook feedback:\nThis session works from the plan ${s.planPath}`) + "\n");
    expect(check(input(s, "Vivera is ready."))).toBeNull();
  });

  test("tool output naming another open plan does not take over from the plan in progress", () => {
    const s = session();
    const other = path.join(s.dir, "docs", "code-plan", "plans", "2026-11-11-other.md");
    fs.writeFileSync(other, PLAN.replace("2/5", "").replace("- [x] Step 2 (GREEN)", "- [ ] Step 2 (GREEN)"));
    fs.writeFileSync(s.transcript, [touch(s.planPath), result(`ps: bun plan-closeout.mjs --readiness ${other}`)].join("\n") + "\n");
    expect(check(input(s, BAR))).toBeNull();
  });

  test("a plan the user names in their own message still counts", () => {
    const s = session();
    fs.writeFileSync(s.transcript, said(`continue ${s.planPath}`) + "\n");
    expect(check(input(s, "Working on it."))).toContain(s.planPath);
  });

  test("transcript text that is not JSONL (the OpenCode plugin) is read whole", () => {
    const s = session();
    expect(meterReason({ transcript: JSON.stringify([{ text: s.planPath }]), cwd: s.dir, message: "Working on it." })).toContain(s.planPath);
  });

  test("a plan path that starts a line inside a multi-line tool input still counts", () => {
    const s = session();
    const run = JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: `cd x\n${s.planPath}` } }] } });
    fs.writeFileSync(s.transcript, run + "\n");
    expect(check(input(s, "Working on it."))).toContain(s.planPath);
  });

  test("a message the user queued mid-turn counts, a queued task notification does not", () => {
    const s = session();
    const queued = (prompt, commandMode) => JSON.stringify({ type: "attachment", attachment: { type: "queued_command", prompt, commandMode } });
    fs.writeFileSync(s.transcript, queued(`<task-notification>${s.planPath}</task-notification>`, "task-notification") + "\n");
    expect(check(input(s, "Working on it."))).toBeNull();
    fs.writeFileSync(s.transcript, JSON.stringify({ type: "attachment", attachment: { type: "queued_command", commandMode: "prompt", isMeta: true, prompt: `<agent-message>${s.planPath}</agent-message>` } }) + "\n");
    expect(check(input(s, "Working on it."))).toBeNull();
    fs.writeFileSync(s.transcript, JSON.stringify({ type: "attachment", attachment: { type: "queued_command", commandMode: "prompt", reminderId: "r1", prompt: s.planPath } }) + "\n");
    expect(check(input(s, "Working on it."))).toBeNull();
    fs.writeFileSync(s.transcript, JSON.stringify({ type: "attachment", attachment: { type: "queued_command", commandMode: "prompt", isMeta: true, humanTurn: true, prompt: s.planPath } }) + "\n");
    expect(check(input(s, "Working on it."))).toContain(s.planPath);
    fs.writeFileSync(s.transcript, queued(`continue ${s.planPath}`, "prompt") + "\n");
    expect(check(input(s, "Working on it."))).toContain(s.planPath);
    fs.writeFileSync(s.transcript, queued([{ type: "image" }, { type: "text", text: `see ${s.planPath}` }], "prompt") + "\n");
    expect(check(input(s, "Working on it."))).toContain(s.planPath);
  });
});
