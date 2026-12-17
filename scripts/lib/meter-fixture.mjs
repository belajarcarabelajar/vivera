// scripts/lib/meter-fixture.mjs
//
// The plan, transcript and Stop hook input the progress meter tests share.
import { afterAll } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Two of five task steps checked; a fenced example and a non-task box must not count.
export const PLAN = [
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
export const scratch = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "require-progress-meter-"));
  made.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

// Transcript lines in Claude Code's JSONL shape. touch: the session wrote the plan, which makes it the session's.
export const tool = (name, input) => JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name, input }] } });
export const touch = (p) => tool("Edit", { file_path: p, old_string: "- [ ]", new_string: "- [x]" });

export function session({ plan = PLAN, planName = "2026-11-27-demo.md", lines } = {}) {
  const dir = scratch();
  const plans = path.join(dir, "docs", "code-plan", "plans");
  fs.mkdirSync(plans, { recursive: true });
  const planPath = path.join(plans, planName);
  if (plan !== null) fs.writeFileSync(planPath, plan);
  const transcript = path.join(dir, "transcript.jsonl");
  fs.writeFileSync(transcript, (lines ?? [touch(planPath)]).join("\n") + "\n");
  return { dir, planPath, transcript };
}

export const input = (s, message, extra = {}) => ({ hook_event_name: "Stop", cwd: s.dir, transcript_path: s.transcript, last_assistant_message: message, ...extra });

export const BAR = "▰▰▰▰▱▱▱▱▱▱ 40% · 2/5 · Task T2: Rule text";
