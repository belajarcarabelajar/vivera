// scripts/require-progress-meter-source.test.mjs
//
// Which plan mentions the progress meter hook counts. The rest of the hook is in require-progress-meter.test.mjs.
import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { checkMeter as check, meterReason } from "../.claude/hooks/require-progress-meter.mjs";
import { BAR, input, PLAN, session, tool, touch } from "./lib/meter-fixture.mjs";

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
    const run = JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: `cd x\nbun scripts/plan-mark-done.mjs \\\n${s.planPath} --task T1` } }] } });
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

  // 2026-12-18: an issue audit read the status of two dozen plans. When the session's own two plans closed, the hook
  // walked back to the last plan it had only read and asked for that plan's 0/61 bar.
  const CLOSED_PLAN = PLAN.replace("status: Approved", "status: Complete");
  test("an open plan the session only read is not its plan, before or after its own plan closes", () => {
    const s = session();
    const own = path.join(s.dir, "docs", "code-plan", "plans", "2026-11-30-own.md");
    const reads = [
      tool("Bash", { command: "git show origin/main:docs/code-plan/plans/2026-11-27-demo.md | rg -m1 '^status'" }),
      tool("Read", { file_path: s.planPath }),
      tool("Grep", { pattern: "status", path: s.planPath }),
      tool("REPL", { code: `await file('${s.planPath}').text()` }),
      tool("Bash", { command: `sed -i s/a/b/ notes.md; bun scripts/plan-closeout.mjs --readiness ${s.planPath}` }),
      tool("Bash", { command: `cat ${s.planPath} > /tmp/copy.md` }),
      tool("Write", { file_path: "/tmp/pr-body.md", content: `Related: \`${s.planPath}\`` }),
      JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: `${s.planPath} is still open.` }] } }),
    ];
    for (const read of reads) {
      fs.writeFileSync(s.transcript, read + "\n");
      expect({ read, reason: check(input(s, "Update.")) }).toEqual({ read, reason: null });
    }
    fs.writeFileSync(own, PLAN.replace("- [ ] Step 1: edit", "- [x] Step 1: edit"));
    fs.writeFileSync(s.transcript, [touch(own), ...reads].join("\n") + "\n");
    expect(check(input(s, "Update."))).toContain(own);
    fs.writeFileSync(own, CLOSED_PLAN);
    fs.writeFileSync(s.transcript, [...reads, touch(own)].join("\n") + "\n");
    expect(check(input(s, "Update."))).toBeNull();
  });

  test("a plan the session writes is its plan, whichever tool writes it", () => {
    const s = session();
    const writes = [
      tool("Write", { file_path: s.planPath, content: PLAN }),
      tool("Bash", { command: `bun ~/vivera/scripts/plan-mark-done.mjs ${s.planPath} --from readiness.log` }),
      tool("Bash", { command: `bun scripts/ultra-plan-runner.mjs ${s.planPath} --execute` }),
      tool("Bash", { command: `cd x && sed -i 's|a|b|' ${s.planPath}` }),
      tool("Bash", { command: `cat > ${s.planPath} <<'EOF'\n# Demo\nEOF` }),
    ];
    for (const write of writes) {
      fs.writeFileSync(s.transcript, write + "\n");
      expect({ write, asked: check(input(s, "Update."))?.includes(s.planPath) ?? false }).toEqual({ write, asked: true });
    }
  });

  test("a compaction summary or an injected message that names an open plan is not the user's own words", () => {
    const s = session();
    for (const flag of ["isCompactSummary", "isMeta"]) {
      fs.writeFileSync(s.transcript, JSON.stringify({ type: "user", [flag]: true, message: { role: "user", content: `Plans read: ${s.planPath}` } }) + "\n");
      expect(check(input(s, "Update."))).toBeNull();
    }
  });
});
